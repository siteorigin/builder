// Design capture for what deleting a layer that holds content asks (#662): a Split of the project's own holding a
// heading, a configured Card placement and a Stack, inside a Section; a Stack holding just one Card; and a page's
// top-level Section holding one Card, the way a section added from Insert sits on the page. Each is deleted from its
// Layers menu, as an author right-clicking it would, and what answers is captured: the question, or the notice that
// says what went when nothing is asked. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/delete-question.mjs
//
// Each capture is verified on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`: a question is framed by its dialog, a notice
// by the whole window.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('delete question capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'delete-question');
mkdirSync(OUT, { recursive: true });
const W = 1440;
const H = 900;

const { WORK, cleanup } = scratch('delete-question');
const { app, win, errors } = await launch(WORK);
// Twice the pixels, as on a Retina display, so the dialog's type and icons are legible in the captures.
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false });
const frame = await createProject(win, {
  name: 'Harbour Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'blank',
  sampleImages: false
});
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );

const pageId = (await snapshot()).site.homePageId;
const owner = { kind: 'page', id: pageId };
const [made, card] = await apply(
  [
    { type: 'component.create', name: 'Split' },
    { type: 'component.create', name: 'Card' }
  ],
  'Create components'
);
const split = made.definitionId;
await apply(
  [
    { type: 'component.setSlot', definitionId: split, slot: 'left', label: 'Left' },
    { type: 'component.setSlot', definitionId: split, slot: 'right', label: 'Right' },
    { type: 'node.insert', owner: { kind: 'component', id: split }, parentId: made.rootNodeId, primitive: 'slot', bind: 'left' },
    { type: 'node.insert', owner: { kind: 'component', id: split }, parentId: made.rootNodeId, primitive: 'slot', bind: 'right' },
    {
      type: 'node.insert',
      owner: { kind: 'component', id: card.definitionId },
      parentId: card.rootNodeId,
      primitive: 'heading',
      text: 'Card title'
    }
  ],
  'Design the components'
);
await apply(
  [
    { type: 'node.insert', newNodeId: 'n_section', owner, componentId: 'layout.section' },
    {
      type: 'node.insert',
      newNodeId: 'n_before',
      owner,
      parentId: 'n_section',
      slot: 'content',
      primitive: 'paragraph',
      text: 'Before the split'
    },
    { type: 'node.insert', newNodeId: 'n_split', owner, parentId: 'n_section', slot: 'content', definitionId: split },
    { type: 'node.insert', newNodeId: 'n_heading', owner, parentId: 'n_split', slot: 'left', primitive: 'heading', text: 'Our story' },
    { type: 'node.insert', newNodeId: 'n_card', owner, parentId: 'n_split', slot: 'left', definitionId: card.definitionId },
    { type: 'node.insert', newNodeId: 'n_stack', owner, parentId: 'n_split', slot: 'right', primitive: 'stack' },
    { type: 'node.insert', newNodeId: 'n_para', owner, parentId: 'n_stack', primitive: 'paragraph', text: 'Inside the stack' },
    { type: 'node.insert', newNodeId: 'n_boxed', owner, parentId: 'n_section', slot: 'content', primitive: 'stack' },
    { type: 'node.insert', newNodeId: 'n_boxedcard', owner, parentId: 'n_boxed', definitionId: card.definitionId },
    { type: 'node.insert', newNodeId: 'n_toplevel', owner, componentId: 'layout.section' },
    { type: 'node.insert', newNodeId: 'n_toplevelcard', owner, parentId: 'n_toplevel', slot: 'content', definitionId: card.definitionId }
  ],
  'Fill the page'
);
await frame.getByText('Inside the stack', { exact: true }).waitFor();

if ((await win.locator('.rail [aria-label="Layers"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail [aria-label="Layers"]').click();
const row = (id) => win.locator(`.layers-tree [data-node="${id}"]`);
const selected = () =>
  win.locator('.layers-tree [role="treeitem"][aria-selected="true"]').evaluateAll((rows) => rows.map((r) => r.dataset.node));
/** Open the branches down to `id` in Layers, select its row, and open its menu. */
async function openMenu(id, path) {
  for (const p of path) {
    await row(p).waitFor();
    if ((await row(p).getAttribute('aria-expanded')) === 'false') await row(p).locator('.tree-toggle').click();
  }
  await row(id).click();
  await eventually(async () => {
    if (JSON.stringify(await selected()) !== JSON.stringify([id])) throw new Error(`${id} is not selected`);
  });
  await row(id).click({ button: 'right' });
  await win.getByRole('menu').waitFor();
}
/** Open `id`'s menu in Layers and choose Delete from it. */
async function deleteFromMenu(id, path) {
  await openMenu(id, path);
  await win
    .getByRole('menu')
    .getByRole('menuitem', { name: /^Delete/ })
    .click();
}

/** The union of the boxes of `sels` (a selector or a list) plus `pad`, inside the window; the whole window without. */
async function frameOf(sels, pad) {
  if (!sels) return { x: 0, y: 0, width: W, height: H };
  const boxes = [];
  for (const sel of [sels].flat()) {
    const b = await win.locator(sel).first().boundingBox();
    if (!b) throw new Error(`nothing of ${sel} to frame`);
    boxes.push(b);
  }
  const x0 = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const y0 = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const x1 = Math.min(W, Math.max(...boxes.map((b) => b.x + b.width)) + pad);
  const y1 = Math.min(H, Math.max(...boxes.map((b) => b.y + b.height)) + pad);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Capture a state in each theme: `check` must be visible at the moment of capture; `around` frames it. */
async function shot(state, check, { themes = ['light', 'dark'], around = '.modal', pad = 36 } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await frameOf(around, pad) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

const dialog = win.getByRole('dialog');
/** What a deletion answered with: the question, captured and then dismissed, or the notice, captured and undone. */
async function answer(state, id) {
  const asked = await Promise.race([
    dialog.waitFor().then(() => true),
    win
      .locator('.toast', { hasText: 'Deleted' })
      .waitFor()
      .then(() => false)
  ]);
  if (asked) {
    await shot(state, '.modal');
    await win.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    return;
  }
  const toast = win.locator('.toast', { hasText: 'Deleted' }).last();
  // Held under the pointer, so the notice stays while it is captured.
  await toast.hover();
  await shot(state, '.toast', { around: null });
  await toast.getByRole('button', { name: 'Undo' }).click();
  await eventually(async () => {
    if (!(await snapshot()).pages[pageId].nodes[id]) throw new Error(`${id} is not back`);
  });
  await win
    .locator('.toast', { hasText: 'Deleted' })
    .waitFor({ state: 'detached', timeout: 10000 })
    .catch(() => {});
}

// The menu an author deletes from, open on the Split: what it offers for a layer that holds content.
await openMenu('n_split', ['n_section']);
await shot('split-menu', '[role="menu"]', { around: ['[role="menu"]', '.layers-tree [data-node="n_split"]'], pad: 24 });
await win.keyboard.press('Escape');
await win.getByRole('menu').waitFor({ state: 'detached' });
await deleteFromMenu('n_split', ['n_section']);
await answer('split-three-items', 'n_split');
// Keeping what it holds, where the menu offers it on its own (Ungroup): what is said, and what is selected.
await openMenu('n_split', ['n_section']);
const ungroup = win.getByRole('menu').getByRole('menuitem', { name: /^Ungroup/ });
if (await ungroup.count()) {
  await ungroup.click();
  const said = win.locator('.toast', { hasText: 'Ungrouped' }).last();
  await said.waitFor();
  await said.hover();
  await shot('split-ungrouped', '.toast', { around: null });
  await said.getByRole('button', { name: 'Undo' }).click();
  await eventually(async () => {
    if (!(await snapshot()).pages[pageId].nodes.n_split) throw new Error('n_split is not back');
  });
} else {
  console.log('no Ungroup offered for the Split: split-ungrouped not captured');
  await win.keyboard.press('Escape');
  await win.getByRole('menu').waitFor({ state: 'detached' });
}
await deleteFromMenu('n_boxed', ['n_section']);
await answer('stack-one-card', 'n_boxed');
await deleteFromMenu('n_toplevel', []);
await answer('page-section-one-card', 'n_toplevel');

if (errors.length) throw new Error(`page errors: ${errors.join('\n')}`);
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
if (written.some((p) => !files.includes(p.split('/').pop()))) throw new Error('a capture is missing from the output folder');
console.log(`\ndelete-question: ${written.length} captures in ${OUT}`);
await app.close();
cleanup();
