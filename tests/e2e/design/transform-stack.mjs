// Transform stack capture harness (#6844): drives the real (built) app at 1280 × 800 to a heading tilted on a card, as
// the issue did it: Rotate with a small Y and Z angle, Skew and Move under Transforms, with a perspective. It writes the
// whole window (the page beside the Inspector, since judging one against the other is the point) in each state that
// carries design weight: the stack from its top and from its end with the origin, the same after Move is moved above
// Skew and Skew is hidden (both by the Inspector's own buttons), a slider held mid-drag with the page following it, the
// quick path of a single Rotate with no stack, the stack showing through on Phone, and a long stack with two of a kind,
// a linked scale and an expression. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/transform-stack.mjs
//
// Each capture is verified after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, openInspector, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('transform stack capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'transform-stack');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-transform-stack');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const HEADING = 'Watercolour weekend';
const TEXT = 'Two days of loose washes and wet-on-wet skies in the studio by the river, for painters starting out.';

const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1280, height: 800 } });
win.setDefaultTimeout(20000);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = await createProject(win, { name: 'Cedar Editions', parentDir: join(WORK, 'sites'), starter: 'business' });
const dock = win.locator('#dock-panel-inspect');

// ---- The card: a container near the top of Home with a heading and a paragraph in it ----
const setup = await win.evaluate(
  async ([heading, text]) => {
    const s = await window.builder.project.snapshot();
    const page = s.state.pages[s.state.site.homePageId];
    const owner = { kind: 'page', id: page.id };
    const r = await window.builder.project.apply(
      { operations: [{ type: 'node.insert', owner, parentId: null, index: 1, primitive: 'container' }] },
      { label: 'Insert the card' }
    );
    if (!r.ok) return { error: JSON.stringify(r.error ?? r) };
    const card = r.results[0].nodeId;
    const filled = await window.builder.project.apply(
      {
        operations: [
          { type: 'node.insert', owner, parentId: card, primitive: 'heading', text: heading },
          { type: 'node.insert', owner, parentId: card, primitive: 'paragraph', text }
        ]
      },
      { label: 'Fill the card' }
    );
    if (!filled.ok) return { error: JSON.stringify(filled.error ?? filled) };
    return { pageId: page.id, card, heading: filled.results[0].nodeId };
  },
  [HEADING, TEXT]
);
if (setup.error) throw new Error(`could not make the card: ${setup.error}`);
const owner = { kind: 'page', id: setup.pageId };
const apply = async (operations) => {
  const r = await win.evaluate((ops) => window.builder.project.apply({ operations: ops }, { label: 'Capture setup' }), operations);
  if (!r.ok) throw new Error(`capture setup refused: ${JSON.stringify(r.error ?? r)}`);
};
const style = (nodeId, property, value, scope = 'base') => ({ type: 'node.setStyle', owner, nodeId, scope, property, value });
/** The heading's own stack as the project holds it. */
const stored = () =>
  win.evaluate(
    ([pageId, id]) => window.builder.project.snapshot().then((s) => s.state.pages[pageId].nodes[id]?.styles?.base?.transform ?? null),
    [setup.pageId, setup.heading]
  );

const TILT = {
  perspective: '900px',
  transforms: [
    { kind: 'rotate', x: '0deg', y: '6deg', z: '-4deg' },
    { kind: 'skew', x: '-7deg', y: '0deg' },
    { kind: 'move', x: '0px', y: '-8px', z: '0px' }
  ]
};
await apply([
  style(setup.card, 'paddingBlock', '48px'),
  style(setup.card, 'paddingInline', '40px'),
  style(setup.card, 'background', { token: 'color.surface' }),
  style(setup.heading, 'transform', TILT)
]);
const onPage = frame.locator(`[data-so-ctx="page:${setup.pageId}"][data-so-node="${setup.heading}"]`).first();
await frame.getByText(HEADING).first().waitFor();

// ---- Select the heading from Layers, as a person would, and open its Transform and motion ----
const rail = win.locator('.rail [aria-label="Layers"]');
if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
const row = win.locator(`[role="tree"][aria-label="Layers"] [data-owner="page:${setup.pageId}"][data-node="${setup.heading}"]`).first();
if (!(await row.isVisible().catch(() => false))) {
  // The card's row opens to show the heading under it.
  const cardRow = win.locator(`[role="tree"][aria-label="Layers"] [data-owner="page:${setup.pageId}"][data-node="${setup.card}"]`).first();
  await cardRow.click();
  await win.keyboard.press('ArrowRight');
  await pause(300);
}
await row.click();
for (let i = 0; i < 40 && (await row.getAttribute('aria-selected')) !== 'true'; i++) await pause(250);
if ((await row.getAttribute('aria-selected')) !== 'true') throw new Error('could not select the heading');
// Layers closed again, so the page gets the room and shows the tilt at a size it can be judged at.
await rail.click();
await pause(600);
await openInspector(win);
const styleHead = dock.locator('.section-head', { hasText: 'Style' }).first();
await styleHead.waitFor();
if ((await styleHead.getAttribute('aria-expanded')) === 'false') await styleHead.click();
const motionToggle = dock.locator('[data-group="motion"] :is(.style-group-toggle, .style-group-more)').first();
await motionToggle.waitFor();
if ((await motionToggle.getAttribute('aria-expanded')) === 'false') await motionToggle.click();
const group = dock.locator('[data-group="motion"]').first();
const stackRow = dock.locator('.style-row[data-prop="transform"]').first();
const originRow = dock.locator('.style-row[data-prop="transformOrigin"]').first();
const stack = () => dock.getByRole('group', { name: 'Transforms layers' }).first();

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(300);
}
/** Put `target` at the top of the dock's scroll (or its end, `where` = 'end'), so the same part shows every time. */
async function scrollDock(target, where = 'start') {
  await target.waitFor();
  await target.evaluate((el, block) => {
    el.scrollIntoView({ block, behavior: 'instant' });
    // The size and state pickers stay at the top of the dock as it scrolls: the target starts below them.
    if (block !== 'start') return;
    let box = el.parentElement;
    while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
    const sticky = box?.querySelector('.style-scope');
    if (box && sticky) box.scrollTop -= sticky.getBoundingClientRect().bottom - box.getBoundingClientRect().top + 8;
  }, where);
  await pause(300);
}
/** The whole window, in each theme, once `check` holds. */
async function shot(state, check, themes = BOTH, { holding = false } = {}) {
  // The pointer rests on the status bar, so no tooltip or hover is caught in the picture (unless a drag holds it).
  if (!holding) await win.mouse.move(640, 790);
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
const visible = (loc) => loc.isVisible().catch(() => false);
const inView = async (loc) => {
  if (!(await visible(loc))) return false;
  const b = await loc.boundingBox();
  return !!b && b.y >= 0 && b.y + 16 <= 800;
};
const kinds = async () => ((await stored())?.transforms ?? []).map((l) => `${l.kind}${l.hidden ? '(hidden)' : ''}`).join(' ');
const device = (name) => win.locator('.toolbar').getByRole('radio', { name, exact: true }).first();
const sizeRadio = (name) => dock.getByRole('radio', { name: new RegExp(`^${name}`) }).first();
const button = (name) => stack().getByRole('button', { name, exact: true }).first();
/** Opens the layer at a place, where the stack shows its layers as lines to open one at a time. */
async function openLayer(at) {
  const line = stack().locator('[data-layer-open]').nth(at);
  if ((await line.count()) && (await line.getAttribute('aria-expanded')) === 'false') {
    await line.click();
    await pause(400);
  }
}

// ---- Desktop: the stack as the issue built it, from its top and from its end ----
await device('Desktop').click();
await pause(800);
await onPage.scrollIntoViewIfNeeded();
await pause(400);
await scrollDock(group);
await shot('stack-top', async () => (await kinds()) === 'rotate skew move' && (await inView(stack())) && (await visible(onPage)));
await scrollDock(originRow, 'end');
await shot('stack-end', async () => (await inView(originRow)) && (await visible(onPage)), LIGHT);

// ---- Move moved above Skew, and Skew hidden, by the Inspector's own buttons ----
await button('Move Move up').click();
await pause(500);
await button('Hide Skew').click();
await pause(800);
if ((await kinds()) !== 'rotate move skew(hidden)') throw new Error(`reorder and hide did not save: ${await kinds()}`);
await scrollDock(group);
await shot('reordered-top', async () => (await kinds()) === 'rotate move skew(hidden)' && (await inView(stack())), LIGHT);
// Hidden Skew opened, where the stack lists its layers one to a line and opens one at a time (#6844).
await openLayer(2);
await scrollDock(originRow, 'end');
await shot('reordered-end', async () => (await kinds()) === 'rotate move skew(hidden)' && (await inView(originRow)), BOTH);

// ---- Mid-drag: Rotate's Z slider held and carried, the page following before anything is saved ----
{
  await openLayer(0);
  await scrollDock(stackRow);
  const dockBox = await dock.boundingBox();
  const canvasNow = () => win.screenshot({ clip: { x: 0, y: 0, width: Math.floor(dockBox.x), height: 800 } });
  const before = await canvasNow();
  const slider = win.getByRole('slider', { name: 'Rotate Z slider' }).first();
  const b = await slider.boundingBox();
  if (!b) throw new Error('Rotate Z has no slider on screen');
  const y = b.y + b.height / 2;
  // From the thumb's place: -4deg on a -180..180 track sits a little left of the middle (the thumb is 14px wide).
  const from = b.x + 7 + (b.width - 14) * ((-4 + 180) / 360);
  await win.mouse.move(from, y);
  await win.mouse.down();
  for (let dx = 2; dx <= 10; dx += 2) {
    await win.mouse.move(from + dx, y);
    await pause(40);
  }
  await pause(500);
  await shot(
    'drag',
    async () => {
      const changed = !(await canvasNow()).equals(before);
      const text = await win.getByRole('textbox', { name: 'Rotate Z' }).first().inputValue();
      if (!changed || text === '-4deg') console.log(`drag check: canvas changed ${changed}, Rotate Z reads ${text}`);
      return changed && text !== '-4deg';
    },
    LIGHT,
    { holding: true }
  );
  // Called off: nothing is saved, and the page goes back.
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await pause(600);
}

// ---- Phone: the stack shows through from All sizes until Phone saves one of its own ----
await device('Phone').click();
await pause(900);
await onPage.scrollIntoViewIfNeeded();
await sizeRadio('Phone').click();
await pause(500);
await scrollDock(group);
await shot('phone-inherited', async () => (await inView(stack())) && (await stack().locator('.style-custom-hint').count()) > 0, LIGHT);
// The first change on Phone (Move hidden to compare) makes Phone a stack of its own: every line stays where it was.
const eyeAt = async () => (await button('Hide Move').boundingBox())?.y ?? -1;
const eyeBefore = await eyeAt();
await button('Hide Move').click();
await pause(800);
await shot(
  'phone-own',
  async () => {
    const after = await eyeAt();
    const pressed = (await button('Hide Move').getAttribute('aria-pressed')) === 'true';
    if (Math.abs(after - eyeBefore) > 0.5 || !pressed) console.log(`phone-own check: eye ${eyeBefore} -> ${after}, pressed ${pressed}`);
    return pressed && Math.abs(after - eyeBefore) <= 0.5 && (await inView(stack()));
  },
  LIGHT
);
await sizeRadio('All sizes').click();
await pause(300);
await device('Desktop').click();
await pause(800);

// ---- By keyboard: Rotate's line opened with Enter, then Tab reaches the way to its axes ----
await scrollDock(stackRow);
await stack().locator('[data-layer-open]').first().focus();
if ((await stack().locator('[data-layer-open]').first().getAttribute('aria-expanded')) === 'true') {
  await win.keyboard.press('Enter');
  await pause(300);
}
await win.keyboard.press('Enter');
await pause(500);
await win.keyboard.press('Tab');
await pause(300);
await shot(
  'keyboard-skip',
  async () =>
    (await stack()
      .locator('[data-layer-skip]')
      .evaluate((el) => el === document.activeElement && el.matches(':focus-visible'))) &&
    (await inView(stack().locator('[data-layer-skip]'))),
  LIGHT,
  { holding: true }
);
await win.keyboard.press('Enter');
await pause(300);
// Out of the field it reached, with nothing typed: no focus left behind for the captures after.
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
// A click on the panel's own title, which does nothing, so what follows is pointer-driven again (no focus ring).
await win.getByText('Inspector', { exact: true }).first().click();
await pause(200);
// Phone's own stack goes again, so what follows is the same as it was before Phone was changed.
await apply([style(setup.heading, 'transform', null, 'phone')]);
await pause(600);

// ---- The quick path: a single Rotate and no stack ----
await apply([style(setup.heading, 'transform', null), style(setup.heading, 'rotate', -4)]);
await pause(800);
await onPage.scrollIntoViewIfNeeded();
await scrollDock(group);
await shot(
  'single-rotate',
  async () =>
    (await stored()) === null && (await inView(dock.locator('.style-row[data-prop="rotate"]').first())) && (await inView(stack())),
  LIGHT
);

// ---- A long stack: two of a kind, a linked scale, an expression the slider cannot read ----
const LONG = {
  perspective: '1200px',
  transforms: [
    { kind: 'move', x: 'calc(2rem + 4px)', y: '0px', z: '0px' },
    { kind: 'rotate', x: '12deg', y: '0deg', z: '0deg' },
    { kind: 'scale', x: '1.05', y: '1.05', z: '1' },
    { kind: 'skew', x: '-6deg', y: '0deg', hidden: true },
    { kind: 'rotate', x: '0deg', y: '0deg', z: '3deg' }
  ]
};
await apply([style(setup.heading, 'rotate', null), style(setup.heading, 'transform', LONG)]);
await pause(800);
await onPage.scrollIntoViewIfNeeded();
await scrollDock(stackRow);
await shot('long-stack', async () => (await kinds()) === 'move rotate scale skew(hidden) rotate' && (await inView(stack())), LIGHT);

// Move opened: its X an expression the slider can't read, the slider drawn off beside it.
const opened = () => stack().locator('[data-layer-body]');
await openLayer(0);
await scrollDock(opened(), 'end');
await shot(
  'long-stack-move',
  async () =>
    (await opened().getByRole('textbox', { name: 'Move X', exact: true }).inputValue()) === 'calc(2rem + 4px)' &&
    (await opened().getByRole('slider', { name: 'Move X slider' }).isDisabled()) &&
    (await inView(opened())),
  LIGHT
);

// Scale opened: X and Y linked, the link in its title.
await openLayer(2);
await scrollDock(opened(), 'end');
await shot(
  'long-stack-scale',
  async () =>
    (await opened().getByRole('button', { name: 'Link Scale X and Y' }).getAttribute('aria-pressed')) === 'true' &&
    (await inView(opened())),
  ['dark']
);

if (errors.length) throw new Error(`page errors: ${errors.join('\n')}`);
await app.close();
cleanup?.();
const files = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('failed-'));
console.log(`wrote ${written.length} captures; ${files.length} PNGs in ${OUT}`);
if (written.length !== 14) throw new Error(`expected 14 captures, wrote ${written.length}`);
