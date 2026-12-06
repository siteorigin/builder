// Copy component in one project, Paste in another (#3475), against the real app: Pricing card is copied in Studio A,
// which is then closed, and pasted into Studio B three times. Absent, it lands with the component it places, as one
// change, and the Inspector says it was imported. Identical, the one B has now is placed again and nothing else lands.
// Changed in B since, the copy lands beside it as "Pricing card 2". One Undo takes back each.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MOD, createProject, eventually, launch, openInspector, scratch, setDeveloperMode, step } from './harness.mjs';

const { WORK, cleanup } = scratch('component-copy-paste');
const { app, win, errors } = await launch(WORK);

const snapshot = () => win.evaluate(async () => await window.builder.project.snapshot());
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
/** The project's own components by name, each with how many times it is placed. */
const components = async () => {
  const st = (await snapshot()).state;
  const uses = {};
  const trees = [
    ...Object.values(st.pages),
    ...Object.values(st.components)
      .map((d) => d.tree)
      .filter(Boolean)
  ];
  for (const t of trees)
    for (const n of Object.values(t.nodes)) if (n.kind === 'instance') uses[n.definitionId] = (uses[n.definitionId] ?? 0) + 1;
  return Object.fromEntries(
    Object.values(st.components)
      .filter((d) => d.owner === 'project')
      .map((d) => [d.name, uses[d.id] ?? 0])
  );
};
const idOf = async (name) => Object.values((await snapshot()).state.components).find((d) => d.owner === 'project' && d.name === name)?.id;
const counts = async () => {
  const st = (await snapshot()).state;
  return { components: Object.keys(st.components).length, styles: st.tokens.custom.length, images: Object.keys(st.assets.assets).length };
};
const applied = async () => (await snapshot()).history.entries.filter((e) => e.applied).length;
const panel = win.locator('.side-panel-view:not([hidden])');
const openRail = async (name) => {
  if ((await win.locator(`.rail [aria-label="${name}"]`).getAttribute('aria-pressed')) !== 'true')
    await win.locator(`.rail [aria-label="${name}"]`).click();
};
const row = (name) => win.locator('[role="tree"][aria-label="Layers"] .list-item', { hasText: name }).first();

step('Studio A: Pricing card, a section of the project’s own placing a Plan title of its own, is copied from Insert');
await createProject(win, { name: 'Studio A', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
const home = { kind: 'page', id: (await snapshot()).state.site.homePageId };
const [{ nodeId: section }] = await apply(
  [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }],
  'Add section'
);
const [{ nodeId: heading }] = await apply(
  [{ type: 'node.insert', owner: home, parentId: section, slot: 'content', primitive: 'heading', text: 'Pro plan' }],
  'Add heading'
);
await apply([{ type: 'component.createFromNode', owner: home, nodeId: heading, name: 'Plan title' }], 'Create title');
await apply([{ type: 'component.createFromNode', owner: home, nodeId: section, name: 'Pricing card' }], 'Create card');
const sourceId = await idOf('Pricing card');
await win.getByRole('button', { name: 'Insert', exact: true }).click();
await panel.getByRole('button', { name: 'Manage Pricing card', exact: true }).click();
await win
  .getByRole('menu')
  .getByRole('menuitem', { name: /^Copy component/ })
  .click();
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
await eventually(
  async () => assert.deepEqual(await components(), { 'Pricing card': 1, 'Plan title': 1 }, 'imported and placed once'),
  30000
);
assert.equal(await applied(), entries + 1, 'as one change');
const pastedId = await idOf('Pricing card');
assert.notEqual(pastedId, undefined);
assert.equal((await snapshot()).state.components[pastedId].provenance?.importedFrom, sourceId, 'it records where it came from');
await openInspector(win);
await win.locator('#dock-panel-inspect .insp-name h3', { hasText: 'Pricing card' }).waitFor();
const componentHead = win.locator('#dock-panel-inspect .section-head', { hasText: /^Component/ }).first();
if ((await componentHead.getAttribute('aria-expanded')) === 'false') await componentHead.click();
await win
  .locator('#dock-panel-inspect [data-component-imported]', {
    hasText: /Imported into this project\. It is independent of the site it came from/
  })
  .waitFor();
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
await eventually(
  async () => assert.deepEqual(await components(), { 'Pricing card': 2, 'Plan title': 1 }, 'a second placement of the same component'),
  30000
);
assert.equal(await idOf('Pricing card'), pastedId, 'the component B has');
assert.deepEqual(await counts(), landed, 'no new component, style or picture');
assert.equal(await applied(), entries + 1, 'as one change');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () =>
  assert.deepEqual(await components(), { 'Pricing card': 1, 'Plan title': 1 }, 'one Undo takes the placement back')
);

step('Changed in B: ⌘V keeps the copy beside it as Pricing card 2, and leaves B’s own as it is');
const titleId = await idOf('Plan title');
const title = (await snapshot()).state.components[titleId];
await apply(
  [
    {
      type: 'node.setStyle',
      owner: { kind: 'component', id: titleId },
      nodeId: title.tree.rootIds[0],
      scope: 'base',
      property: 'color',
      value: '#123456'
    }
  ],
  'Recolour the title'
);
const edited = JSON.stringify((await snapshot()).state.components[pastedId]);
await row('Pricing card').click();
entries = await applied();
await win.keyboard.press(`${MOD}+v`);
await eventually(
  async () =>
    assert.deepEqual(
      await components(),
      { 'Pricing card': 1, 'Plan title': 1, 'Pricing card 2': 1, 'Plan title 2': 1 },
      'the copy lands beside it'
    ),
  30000
);
assert.equal(await applied(), entries + 1, 'as one change');
assert.equal(JSON.stringify((await snapshot()).state.components[pastedId]), edited, 'B’s own Pricing card is as it was');
await win.locator('.toast', { hasText: 'This project already has a different Pricing card, so it was added as Pricing card 2.' }).waitFor();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await components(), { 'Pricing card': 1, 'Plan title': 1 }, 'one Undo takes the copy back'));
assert.equal(JSON.stringify((await snapshot()).state.components[pastedId]), edited);

const rail = (name) => win.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
const card = (name, group) =>
  win
    .locator(`.cmp-group${group ? `[data-group="${group}"]` : ''} .cmp-row`, {
      has: win.locator('.cmp-card strong', { hasText: new RegExp(`^${name}$`) })
    })
    .first();
const placed = async (pageId) => {
  const p = (await snapshot()).state.pages[pageId];
  return p.rootIds.map((id) => p.nodes[id].definitionId);
};
const projectOwned = async () => Object.values((await snapshot()).state.components).filter((d) => d.owner === 'project').length;
const openPage = async (title) => {
  await win.locator('.toolbar-page').click();
  await win.locator('[role="menu"]').waitFor();
  await win.locator('[role="menu"] [role^="menuitem"]', { hasText: new RegExp(`^${title}`) }).click();
  await win.locator('[role="menu"]').waitFor({ state: 'detached' });
  await eventually(async () => assert.match(await win.locator('.toolbar-page').innerText(), new RegExp(title), `${title} is open`));
};

step('Components tab: Pricing card is copied from its card and pasted on another page, and one Undo takes it back');
const [{ pageId: about }] = await apply([{ type: 'page.create', title: 'About' }], 'Add About');
await rail('Components').click();
await card('Pricing card', 'own').hover();
await card('Pricing card', 'own').getByRole('button', { name: 'Copy Pricing card' }).click();
await win.locator('.toast', { hasText: 'Copied Pricing card' }).waitFor();
await eventually(async () =>
  assert.match(
    await win.locator('.cmp-copied').innerText(),
    /^Copied Pricing card\s+Paste on any page\s+·\s+\S+V$/,
    'the tab names the copy and gives its paste shortcut'
  )
);
await openPage('About');
const aboutBefore = await placed(about);
entries = await applied();
await win.keyboard.press(`${MOD}+v`);
await eventually(
  async () => assert.deepEqual(await placed(about), [...aboutBefore, pastedId], 'a placement of the same Pricing card lands on About'),
  30000
);
assert.equal(await applied(), entries + 1, 'as one change');
assert.deepEqual(await components(), { 'Pricing card': 2, 'Plan title': 1 }, 'and no new component');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await placed(about), aboutBefore, 'one Undo takes it back'));

step('Components tab: the theme’s original of a component with an editable copy is pasted beside that copy, never as another copy');
// Search opens the matching catalogue section even when its group is folded.
await panel.getByRole('searchbox', { name: 'Search components' }).fill('Gallery');
// The author's version of the theme's Gallery, placed on About: its card in the theme's group then says so.
const galleryKey = await card('Gallery', 'theme').locator('.cmp-card').getAttribute('data-key');
const galleryId = galleryKey.replace(/^(def|theme):/, '');
// Gallery is code: an editable copy of it needs Developer mode.
await setDeveloperMode(win, true);
const [{ definitionId: mine }] = await apply(
  [{ type: 'component.duplicate', definitionId: galleryId, name: 'My gallery' }],
  'Make my gallery'
);
const [{ nodeId: version }] = await apply(
  [{ type: 'node.insert', owner: { kind: 'page', id: about }, parentId: null, index: 0, definitionId: mine }],
  'Place my gallery'
);
// A section after it, so the original has to land between the two rather than at the end.
await apply(
  [{ type: 'node.insert', owner: { kind: 'page', id: about }, parentId: null, componentId: 'layout.section' }],
  'Add a section after it'
);
const original = card('Gallery', 'theme');
await eventually(async () =>
  assert.equal(
    await original.locator('[data-edited]').innerText(),
    'Your edited copy: My gallery',
    'the theme’s card says the author has a version'
  )
);
await original.hover();
await original.getByRole('button', { name: 'Copy Gallery' }).click();
await win
  .getByRole('menu')
  .getByRole('menuitem', { name: /^Copy original/ })
  .click();
await win.locator('.toast', { hasText: 'Copied Gallery' }).waitFor();
await rail('Layers').click();
await row('My gallery').click();
const own = await projectOwned();
const withVersion = await placed(about);
entries = await applied();
await win.keyboard.press(`${MOD}+v`);
assert.ok(withVersion.length >= 2 && withVersion[0] === mine, 'About has the author’s version first, then a section');
await eventually(
  async () =>
    assert.deepEqual(
      await placed(about),
      [mine, galleryId, ...withVersion.slice(1)],
      'the original lands right after the author’s version, before the section'
    ),
  30000
);
const st = (await snapshot()).state;
assert.equal(st.components[galleryId].owner, 'theme', 'as the theme’s own Gallery');
assert.equal(st.themeLock.components[galleryId]?.componentId, st.components[galleryId].componentId, 'with its record of the theme');
assert.equal(await projectOwned(), own, 'and no other copy of it');
assert.equal(await applied(), entries + 1, 'as one change');
assert.equal((await snapshot()).state.pages[about].rootIds[0], version, 'the author’s version stays where it was');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await placed(about), withVersion, 'one Undo takes the original back'));
assert.equal(await win.locator('.toast.error').count(), 0, 'no error is shown');

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ncomponent-copy-paste: passed');
