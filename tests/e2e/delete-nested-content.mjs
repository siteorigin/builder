// Deleting a parent that holds a component placement, against the real app: a Split of the project's own with two
// slots, in a Section between two paragraphs, holds a heading and a configured Card placement in one slot and a Stack
// in the other. The Delete key takes the Split with everything in it at once, asking nothing; Ungroup, from the Layers
// menu, keeps what was placed in it where it was, selected. Each is one change, said in a notice whose Undo takes it
// back in one step. A page's Section holding a Card goes at once the same way, and offers no Ungroup.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('delete-nested-content');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Nested Studio', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
// The project records a change's History step just after its documents, so a read can see the one before the other.
const history = () =>
  win.evaluate(async () => (await window.builder.project.snapshot()).history.entries.filter((e) => e.applied).map((e) => e.label));
/** The newest History entry, applied or not. */
const newest = () =>
  win.evaluate(async () =>
    (({ label, applied }) => ({ label, applied }))((await window.builder.project.snapshot()).history.entries.at(-1))
  );
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
const menu = win.getByRole('menu');
const row = (id) => win.locator(`.layers-tree [data-node="${id}"]`);
const selected = () =>
  win.locator('.layers-tree [role="treeitem"][aria-selected="true"]').evaluateAll((rows) => rows.map((r) => r.dataset.node));
/** The notice saying exactly `text`. */
const toastFor = (text) => win.locator('.toast').filter({ has: win.getByText(text, { exact: true }) });
/** Every value with its keys in order, so two reads of the same project compare equal however it lists them. */
const canonical = (v) =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x
  );

step(
  'a Split holding a heading, a configured Card and a Stack, in a Section between two paragraphs, an empty Section, and a Section holding a Card'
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
    {
      type: 'node.insert',
      newNodeId: 'n_after',
      owner,
      parentId: 'n_section',
      slot: 'content',
      primitive: 'paragraph',
      text: 'After the split'
    },
    { type: 'node.insert', newNodeId: 'n_heading', owner, parentId: 'n_split', slot: 'left', primitive: 'heading', text: 'Our story' },
    { type: 'node.insert', newNodeId: 'n_card', owner, parentId: 'n_split', slot: 'left', definitionId: card.definitionId },
    { type: 'node.setStyle', owner, nodeId: 'n_card', scope: 'base', property: 'background', value: '#e8f0ff' },
    { type: 'node.insert', newNodeId: 'n_stack', owner, parentId: 'n_split', slot: 'right', primitive: 'stack' },
    { type: 'node.insert', newNodeId: 'n_para', owner, parentId: 'n_stack', primitive: 'paragraph', text: 'Inside the stack' },
    { type: 'node.insert', newNodeId: 'n_empty', owner, componentId: 'layout.section' },
    { type: 'node.insert', newNodeId: 'n_cardsection', owner, componentId: 'layout.section' },
    { type: 'node.insert', newNodeId: 'n_alone', owner, parentId: 'n_cardsection', slot: 'content', definitionId: card.definitionId }
  ],
  'Fill the page'
);
await frame.getByText('Inside the stack', { exact: true }).waitFor();
const page = async () => JSON.stringify((await snapshot()).pages[pageId]);
const library = async () => canonical((await snapshot()).components);
const content = async () => (await snapshot()).pages[pageId].nodes.n_section.slots.content;
const before = await page();
const libraryBefore = await library();

if ((await win.locator('.rail [aria-label="Layers"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail [aria-label="Layers"]').click();
/** Select the Split in Layers, opening its Section's branch first, with the keyboard on its row. */
const pickSplit = async () => {
  await row('n_section').waitFor();
  if ((await row('n_section').getAttribute('aria-expanded')) === 'false') await row('n_section').locator('.tree-toggle').click();
  await row('n_split').click();
  await eventually(async () => assert.deepEqual(await selected(), ['n_split'], 'the Split is selected'));
  await eventually(async () => assert.ok(await row('n_split').evaluate((r) => r === document.activeElement), 'its row has the keyboard'));
};
/** After an Undo: the page as it was, and the change it took back still in History, no longer applied (to redo). */
const restored = async (applied, label, what) => {
  await eventually(async () => assert.equal(await page(), before, what));
  await eventually(async () => assert.deepEqual(await history(), applied, 'only the change is undone in History'));
  assert.deepEqual(await newest(), { label, applied: false }, 'it can be redone');
};

step(
  'the Delete key takes the Split and everything in it at once, asking nothing; the library keeps its components; one Undo puts it all back'
);
await pickSplit();
let applied = await history();
await win.keyboard.press('Delete');
await eventually(async () => assert.deepEqual(await content(), ['n_before', 'n_after'], 'the Split is gone from between the paragraphs'));
assert.equal(await win.getByRole('dialog').count(), 0, 'nothing was asked');
// Held under the pointer, so it stays while the rest is checked.
await toastFor('Deleted Split and its contents').hover();
const afterAll = (await snapshot()).pages[pageId].nodes;
for (const id of ['n_split', 'n_heading', 'n_card', 'n_stack', 'n_para']) assert.equal(afterAll[id], undefined, `${id} went with it`);
assert.equal(await library(), libraryBefore, 'the Split and Card components stay in the library as they were');
await eventually(async () => assert.deepEqual(await history(), [...applied, 'Delete Split on Home'], 'one change'));
await eventually(async () => assert.deepEqual(await selected(), [], 'nothing that went is still selected'));
await win.screenshot({ path: join(SHOTS, 'delete-nested-deleted.png') });
await toastFor('Deleted Split and its contents').getByRole('button', { name: 'Undo' }).click();
await restored(applied, 'Delete Split on Home', 'one Undo restores the page exactly');
await frame.getByText('Inside the stack', { exact: true }).waitFor();

step('Ungroup, from the Layers menu, puts what was placed in the Split in its place, selected, as one change');
await pickSplit();
applied = await history();
await row('n_split').click({ button: 'right' });
const ungroup = menu.getByRole('menuitem', { name: /^Ungroup/ });
await ungroup.getByText('Keeps what was placed in it', { exact: true }).waitFor();
await ungroup.click();
await eventually(async () =>
  assert.deepEqual(await content(), ['n_before', 'n_heading', 'n_card', 'n_stack', 'n_after'], 'its content takes its place, in order')
);
await toastFor('Ungrouped Split and kept what was placed in it.').hover();
const kept = (await snapshot()).pages[pageId].nodes;
assert.equal(kept.n_split, undefined, 'the Split itself is gone');
const original = JSON.parse(before).nodes;
// The Card keeps its own background, and every kept node its ID, content and what it holds.
for (const id of ['n_heading', 'n_card', 'n_stack', 'n_para']) assert.deepEqual(kept[id], original[id], `${id} is kept as it was`);
assert.match(JSON.stringify(kept.n_card), /#e8f0ff/, 'the Card’s own style is among what it keeps');
assert.equal(await library(), libraryBefore, 'the library is as it was');
await eventually(async () => assert.deepEqual(await history(), [...applied, 'Ungroup Split on Home'], 'one change'));
await eventually(async () => assert.deepEqual(await selected(), ['n_heading', 'n_card', 'n_stack'], 'what took its place is selected'));
await frame.getByText('Inside the stack', { exact: true }).waitFor();
await win.screenshot({ path: join(SHOTS, 'delete-nested-ungrouped.png') });
await toastFor('Ungrouped Split and kept what was placed in it.').getByRole('button', { name: 'Undo' }).click();
await restored(applied, 'Ungroup Split on Home', 'one Undo puts the Split back with its slots as they were');

step('a page’s Section holding a Card offers no Ungroup, and its menu’s Delete takes it with the Card at once');
await row('n_cardsection').click();
await eventually(async () => assert.deepEqual(await selected(), ['n_cardsection']));
applied = await history();
await row('n_cardsection').click({ button: 'right' });
await menu.getByRole('menuitem', { name: /^Delete/ }).waitFor();
assert.equal(await menu.getByRole('menuitem', { name: /^Ungroup/ }).count(), 0, 'no Ungroup for a section of the page');
await menu.getByRole('menuitem', { name: /^Delete/ }).click();
await eventually(async () => assert.ok(!(await snapshot()).pages[pageId].rootIds.includes('n_cardsection'), 'the Section is gone'));
assert.equal(await win.getByRole('dialog').count(), 0, 'nothing was asked');
assert.equal((await snapshot()).pages[pageId].nodes.n_alone, undefined, 'the Card went with it');
await eventually(async () => assert.deepEqual(await history(), [...applied, 'Delete Section on Home'], 'one change'));
await toastFor('Deleted Section and its contents').getByRole('button', { name: 'Undo' }).click();
await eventually(async () => assert.ok((await snapshot()).pages[pageId].rootIds.includes('n_cardsection'), 'one Undo puts it back'));

step('an empty Section is deleted at once, said as itself alone');
await row('n_empty').click();
await eventually(async () => assert.deepEqual(await selected(), ['n_empty']));
applied = await history();
await win.keyboard.press('Delete');
await eventually(async () => assert.ok(!(await snapshot()).pages[pageId].rootIds.includes('n_empty'), 'the empty Section is gone'));
assert.equal(await win.getByRole('dialog').count(), 0, 'nothing was asked');
await eventually(async () => assert.deepEqual(await history(), [...applied, 'Delete Section on Home'], 'one change'));
await toastFor('Deleted Section').waitFor();

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\ndelete-nested-content: all checks passed');
