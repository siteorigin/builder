// Copy component in one project, Paste in another (#3475), against the real app: Pricing card is copied in Studio A,
// which is then closed, and pasted into Studio B three times. Absent, it lands with the component it places, as one
// change, and the Inspector says it was imported. Identical, the one B has now is placed again and nothing else lands.
// Changed in B since, the copy lands beside it as "Pricing card 2". One Undo takes back each.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, openInspector, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('component-copy-paste');
const { app, win, errors } = await launch(WORK);

const snapshot = () => win.evaluate(async () => await window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(async ([operations, label]) => {
    const r = await window.builder.project.apply({ operations, label });
    if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
    return r.results;
  }, [operations, label]);
/** The project's own components by name, each with how many times it is placed. */
const components = async () => {
  const st = (await snapshot()).state;
  const uses = {};
  const trees = [...Object.values(st.pages), ...Object.values(st.components).map((d) => d.tree).filter(Boolean)];
  for (const t of trees) for (const n of Object.values(t.nodes)) if (n.kind === 'instance') uses[n.definitionId] = (uses[n.definitionId] ?? 0) + 1;
  return Object.fromEntries(Object.values(st.components).filter((d) => d.owner === 'project').map((d) => [d.name, uses[d.id] ?? 0]));
};
const idOf = async (name) => Object.values((await snapshot()).state.components).find((d) => d.owner === 'project' && d.name === name)?.id;
const counts = async () => {
  const st = (await snapshot()).state;
  return { components: Object.keys(st.components).length, styles: st.tokens.custom.length, images: Object.keys(st.assets.assets).length };
};
const applied = async () => (await snapshot()).history.entries.filter((e) => e.applied).length;
const panel = win.locator('.side-panel-view:not([hidden])');
const openRail = async (name) => {
  if ((await win.locator(`.rail [aria-label="${name}"]`).getAttribute('aria-pressed')) !== 'true') await win.locator(`.rail [aria-label="${name}"]`).click();
};
const row = (name) => win.locator('[role="tree"][aria-label="Layers"] .list-item', { hasText: name }).first();

step('Studio A: Pricing card, a section of the project’s own placing a Plan title of its own, is copied from Insert');
await createProject(win, { name: 'Studio A', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
const home = { kind: 'page', id: (await snapshot()).state.site.homePageId };
const [{ nodeId: section }] = await apply([{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }], 'Add section');
const [{ nodeId: heading }] = await apply([{ type: 'node.insert', owner: home, parentId: section, slot: 'content', primitive: 'heading', text: 'Pro plan' }], 'Add heading');
await apply([{ type: 'component.createFromNode', owner: home, nodeId: heading, name: 'Plan title' }], 'Create title');
await apply([{ type: 'component.createFromNode', owner: home, nodeId: section, name: 'Pricing card' }], 'Create card');
const sourceId = await idOf('Pricing card');
await win.getByRole('button', { name: 'Insert', exact: true }).click();
await panel.getByRole('button', { name: 'Manage Pricing card', exact: true }).click();
await win.getByRole('menu').getByRole('menuitem', { name: /^Copy component/ }).click();
await win.locator('.toast', { hasText: 'Copied Pricing card' }).waitFor();

step('Studio A closes, and Studio B opens with nothing of its own');
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await createProject(win, { name: 'Studio B', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
assert.deepEqual(await components(), {}, 'Studio B starts with no components of its own');
const empty = await counts();

step('Absent: Paste lands Pricing card with its Plan title, placed, as one change the Inspector calls imported');
await openRail('Layers');
let entries = await applied();
await panel.getByRole('button', { name: 'Paste Pricing card' }).click();
await eventually(async () => assert.deepEqual(await components(), { 'Pricing card': 1, 'Plan title': 1 }, 'imported and placed once'), 30000);
assert.equal(await applied(), entries + 1, 'as one change');
const pastedId = await idOf('Pricing card');
assert.notEqual(pastedId, undefined);
assert.equal((await snapshot()).state.components[pastedId].provenance?.importedFrom, sourceId, 'it records where it came from');
await openInspector(win);
await win.locator('#dock-panel-inspect .insp-name h3', { hasText: 'Pricing card' }).waitFor();
const componentHead = win.locator('#dock-panel-inspect .section-head', { hasText: /^Component/ }).first();
if ((await componentHead.getAttribute('aria-expanded')) === 'false') await componentHead.click();
await win.locator('#dock-panel-inspect [data-component-imported]', { hasText: /Imported into this project\. It is independent of the site it came from/ }).waitFor();
assert.equal(await win.locator('.toast.error').count(), 0, 'no error is shown');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await components(), {}, 'one Undo takes the components and the placement back'));
assert.deepEqual(await counts(), empty, 'and nothing else is left');
// Redone, B has the card for the next paste.
await win.keyboard.press(`${MOD}+Shift+z`);
await eventually(async () => assert.deepEqual(await components(), { 'Pricing card': 1, 'Plan title': 1 }));
const landed = await counts();

step('Identical: ⌘V places the Pricing card B has now, and nothing else lands');
await openRail('Layers');
await row('Pricing card').click();
entries = await applied();
await win.keyboard.press(`${MOD}+v`);
await eventually(async () => assert.deepEqual(await components(), { 'Pricing card': 2, 'Plan title': 1 }, 'a second placement of the same component'), 30000);
assert.equal(await idOf('Pricing card'), pastedId, 'the component B has');
assert.deepEqual(await counts(), landed, 'no new component, style or picture');
assert.equal(await applied(), entries + 1, 'as one change');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await components(), { 'Pricing card': 1, 'Plan title': 1 }, 'one Undo takes the placement back'));

step('Changed in B: ⌘V keeps the copy beside it as Pricing card 2, and leaves B’s own as it is');
const titleId = await idOf('Plan title');
const title = (await snapshot()).state.components[titleId];
await apply([{ type: 'node.setStyle', owner: { kind: 'component', id: titleId }, nodeId: title.tree.rootIds[0], scope: 'base', property: 'color', value: '#123456' }], 'Recolour the title');
const edited = JSON.stringify((await snapshot()).state.components[pastedId]);
await row('Pricing card').click();
entries = await applied();
await win.keyboard.press(`${MOD}+v`);
await eventually(async () => assert.deepEqual(await components(), { 'Pricing card': 1, 'Plan title': 1, 'Pricing card 2': 1, 'Plan title 2': 1 }, 'the copy lands beside it'), 30000);
assert.equal(await applied(), entries + 1, 'as one change');
assert.equal(JSON.stringify((await snapshot()).state.components[pastedId]), edited, 'B’s own Pricing card is as it was');
await win.locator('.toast', { hasText: 'This project already has a different Pricing card, so it was added as Pricing card 2.' }).waitFor();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await components(), { 'Pricing card': 1, 'Plan title': 1 }, 'one Undo takes the copy back'));
assert.equal(JSON.stringify((await snapshot()).state.components[pastedId]), edited);

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ncomponent-copy-paste: passed');
