// Copy and Paste in the menus, and Paste right after switching pages (#200): Gallery is copied from Home with the
// pointer alone and pasted onto Contact; ⌘V works the instant the toolbar's page switcher or the command menu has
// picked the page (focus is left on the switcher, outside every control the shortcut used to listen to); the same
// items are in the chip's More actions, the Layers menu, the Inspector's actions and the command menu, Paste unavailable
// until something is copied; and a section can be pasted inside a component edited everywhere. A section copied in
// Webflow's Designer pastes with ⌘V from the canvas and the page, unless a Copy made here since is newer (#5387).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, clickPreview, createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('copy-paste');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, {
  name: 'Copy Paste Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});

/** The names of a page's sections, top to bottom. */
const sectionsOn = (title) =>
  win.evaluate(async (t) => {
    const s = await window.builder.project.snapshot();
    const p = Object.values(s.state.pages).find((x) => x.title === t);
    return p.rootIds.map((id) => s.state.components[p.nodes[id].definitionId]?.name ?? p.nodes[id].kind);
  }, title);
const count = async (title, name) => (await sectionsOn(title)).filter((n) => n === name).length;
const row = (name) => win.locator('[role="tree"][aria-label="Layers"] .list-item', { hasText: name }).first();
const pageRow = (title) => win.locator('.side-panel-view:not([hidden]) [data-page]', { hasText: title }).first();
const menuItems = async () =>
  (await win.locator('[role="menu"] [role^="menuitem"]').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim());
const closeMenu = async () => {
  await win.keyboard.press('Escape');
  await win.locator('[role="menu"]').waitFor({ state: 'detached' });
};
/** The item of the open menu with this name: its state, and the item itself. */
/** The menu entries for Copy and Paste themselves, not Copy style and Paste style. */
const COPY = /^Copy(?! style)/;
const PASTE = /^Paste(?! style)/;
const item = (name) => win.locator('[role="menu"]').getByRole('menuitem', { name: new RegExp(`^${name}(?! style)`) });
const editorFocus = () =>
  win.evaluate(() => document.activeElement?.closest('.toolbar') !== null && document.activeElement?.closest('.toolbar') !== undefined);
const openCmdk = async (q) => {
  await win.keyboard.press(`${MOD}+K`);
  await win.locator('.cmdk').waitFor();
  if (q) await win.keyboard.type(q);
};

assert.equal(await count('Home', 'Gallery'), 1, 'Home starts with one Gallery');
assert.equal(await count('Contact', 'Gallery'), 0, 'Contact starts without one');
await win.locator('.rail [aria-label="Layers"]').click();

step('Copy and Paste are in the Layers menu, and Paste is unavailable until something is copied');
await row('Gallery').click({ button: 'right' });
await win.locator('[role="menu"]').waitFor();
let names = await menuItems();
assert.ok(
  names.some((n) => COPY.test(n)),
  `Copy is listed: ${names.join(' | ')}`
);
assert.ok(
  names.some((n) => PASTE.test(n)),
  `Paste is listed: ${names.join(' | ')}`
);
assert.equal(await item('Paste').getAttribute('aria-disabled'), 'true', 'Paste is unavailable with nothing copied');
assert.match(await item('Copy').innerText(), /(⌘|Ctrl\+)C/, 'Copy shows its shortcut');
await item('Copy').click();
await win.locator('.toast', { hasText: 'Copied Gallery' }).waitFor();

step('⌘V pastes the moment the toolbar’s page switcher has picked Contact, with focus still on the switcher');
await win.locator('.toolbar-page').click();
await win.locator('[role="menu"]').waitFor();
await win.locator('[role="menu"] [role^="menuitem"]', { hasText: /^Contact/ }).click();
await win.locator('[role="menu"]').waitFor({ state: 'detached' });
await eventually(async () => assert.match(await win.locator('.toolbar-page').innerText(), /Contact/, 'Contact is open'));
await eventually(async () =>
  assert.equal(await editorFocus(), true, 'focus is left on the toolbar, outside the controls ⌘V used to listen to')
);
await win.keyboard.press(`${MOD}+v`);
await eventually(async () => assert.equal(await count('Contact', 'Gallery'), 1, 'Gallery is pasted onto Contact'));
await win.waitForTimeout(300);
assert.equal(await count('Contact', 'Gallery'), 1, 'and only once');
assert.equal(await count('Home', 'Gallery'), 1, 'Home still has its own');
assert.equal(await win.locator('.toast.error').count(), 0, 'no error is shown');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await count('Contact', 'Gallery'), 0, 'one Undo takes the paste back'));

step('⌘V pastes the moment the command menu has picked About, with focus back on the switcher');
await win.locator('.toolbar-page').focus();
await openCmdk('go to about');
await win.keyboard.press('Enter');
await win.locator('.cmdk').waitFor({ state: 'detached' });
await eventually(async () => assert.match(await win.locator('.toolbar-page').innerText(), /About/, 'About is open'));
await eventually(async () => assert.equal(await editorFocus(), true, 'focus is back on the switcher'));
await win.keyboard.press(`${MOD}+v`);
await eventually(async () => assert.equal(await count('About', 'Gallery'), 1, 'Gallery is pasted onto About'));
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await count('About', 'Gallery'), 0));

step('⌘V stays out of a text field: the toolbar’s width field keeps its own paste');
await win.getByLabel('Preview width in pixels').focus();
const aboutJson = () =>
  win.evaluate(async () => {
    const s = await window.builder.project.snapshot();
    return JSON.stringify(Object.values(s.state.pages).find((x) => x.title === 'About'));
  });
await win.waitForTimeout(500);
const before = await aboutJson();
await win.keyboard.press(`${MOD}+v`);
await win.waitForTimeout(400);
assert.equal(await count('About', 'Gallery'), 0, 'nothing is pasted from a text field');
assert.equal(await aboutJson(), before, 'and the page is unchanged');
await win.locator('.toolbar-page').focus();

step('Paste from the Layers menu goes after the section it names, and the same items are in the other menus');
await win.locator('.rail [aria-label="Pages"]').click();
await pageRow('Contact').click();
await win.locator('.rail [aria-label="Layers"]').click();
const contactFirst = (await sectionsOn('Contact'))[0];
await row(contactFirst).click({ button: 'right' });
await win.locator('[role="menu"]').waitFor();
assert.notEqual(await item('Paste').getAttribute('aria-disabled'), 'true', 'Paste is available now');
await item('Paste').click();
await eventually(async () =>
  assert.deepEqual(
    (await sectionsOn('Contact')).slice(0, 2),
    [contactFirst, 'Gallery'],
    'Gallery lands right after the section the menu named'
  )
);
// The snapshot can precede the preview: wait for the new section and its chip, or we open the old section's menu.
const gallery = await win.evaluate(async () => {
  const { state } = await window.builder.project.snapshot();
  return Object.values(state.pages).find((p) => p.title === 'Contact').rootIds[1];
});
await frame.locator(`[data-so-node="${gallery}"]`).first().waitFor();
await win.locator('.ov-chip', { hasText: 'Gallery' }).getByRole('button', { name: 'More actions' }).click();
await win.getByRole('menu', { name: 'Gallery actions' }).waitFor();
names = await menuItems();
assert.ok(
  names.some((n) => COPY.test(n)) && names.some((n) => PASTE.test(n)),
  `the chip’s More actions lists Copy and Paste: ${names.join(' | ')}`
);
await closeMenu();
await win.getByRole('button', { name: /^More actions for / }).click();
await win.locator('[role="menu"]').waitFor();
names = await menuItems();
assert.ok(
  names.some((n) => COPY.test(n)) && names.some((n) => PASTE.test(n)),
  `the Inspector’s More actions lists Copy and Paste: ${names.join(' | ')}`
);
await closeMenu();
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await count('Contact', 'Gallery'), 0));

step('the command menu copies and pastes too');
await row(contactFirst).click();
await openCmdk('copy the selected');
await win.locator('.cmdk [role="option"]', { hasText: 'Copy the selected section or element' }).click();
await win.locator('.cmdk').waitFor({ state: 'detached' });
await win.locator('.toast', { hasText: `Copied ${contactFirst}` }).waitFor();
await openCmdk('paste the copied');
await win.locator('.cmdk [role="option"]', { hasText: 'Paste the copied section or element' }).click();
await win.locator('.cmdk').waitFor({ state: 'detached' });
await eventually(async () => assert.equal(await count('Contact', contactFirst), 2, 'the copied section is pasted after the selection'));
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal(await count('Contact', contactFirst), 1));

step('an empty page offers Paste where its first section would go, and ⌘V works from its buttons');
assert.ok(
  (await win.evaluate(() => window.builder.project.apply({ operations: [{ type: 'page.create', title: 'Blank' }] }, { label: 'Add page' })))
    .ok
);
await win.locator('.rail [aria-label="Pages"]').click();
await pageRow('Blank').click();
await eventually(async () => assert.deepEqual(await sectionsOn('Blank'), [], 'the new page has no sections'));
// Pointer only: the empty page's card in the editor.
await win
  .getByTestId('canvas-empty-page')
  .getByRole('button', { name: /^Paste / })
  .click();
await eventually(async () => assert.equal(await count('Blank', contactFirst), 1, 'the copied section is the page’s first'));
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await sectionsOn('Blank'), []));
// And the same in Layers, where ⌘V also gets through from the Add sections button it stops other keys at.
await win.locator('.rail [aria-label="Layers"]').click();
await win
  .locator('.layers-empty')
  .getByRole('button', { name: /^Paste / })
  .click();
await eventually(async () => assert.equal(await count('Blank', contactFirst), 1, 'Layers’ own button pastes it too'));
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await sectionsOn('Blank'), []));
await win
  .locator('.layers-empty')
  .getByRole('button', { name: /Add sections/ })
  .focus();
await win.keyboard.press(`${MOD}+v`);
await eventually(async () => assert.equal(await count('Blank', contactFirst), 1, '⌘V from the Add sections button pastes it'));
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await sectionsOn('Blank'), []));

step('Paste is offered inside a component edited everywhere, and the copy lands inside it');
await win.locator('.rail [aria-label="Pages"]').click();
await pageRow('Home').click();
await win.locator('.rail [aria-label="Layers"]').click();
await row('Gallery').click();
await win.keyboard.press(`${MOD}+c`);
await win.locator('.toast', { hasText: 'Copied Gallery' }).last().waitFor();
const editableGrid = await win.evaluate(async () => {
  const s = await window.builder.project.snapshot();
  const home = s.state.site.homePageId;
  const made = await window.builder.project.apply(
    {
      operations: [
        {
          type: 'component.upsert',
          name: 'Services grid',
          properties: {},
          nodes: [
            { kind: 'element', id: 'root', tag: 'section', children: ['heading'] },
            { kind: 'text', id: 'heading', tag: 'h2', text: 'Editable services' }
          ]
        }
      ]
    },
    { label: 'Make editable grid' }
  );
  if (!made.ok) throw new Error(made.error?.message);
  const placed = await window.builder.project.apply(
    {
      operations: [{ type: 'node.insert', owner: { kind: 'page', id: home }, parentId: null, definitionId: made.results[0].definitionId }]
    },
    { label: 'Place editable grid' }
  );
  if (!placed.ok) throw new Error(placed.error?.message);
  return placed.results[0].nodeId;
});
await win.locator(`[role="tree"][aria-label="Layers"] .list-item[data-node="${editableGrid}"]`).click();
const componentSection = win.locator('.section-head', { hasText: 'Component' });
if ((await componentSection.getAttribute('aria-expanded')) === 'false') await componentSection.click();
await win.getByRole('button', { name: 'Edit everywhere…' }).first().click();
await win
  .getByRole('dialog')
  .getByRole('button', { name: /Edit (everywhere|design)/ })
  .click();
await win.locator('.mode-band').waitFor();
const design = () =>
  win.evaluate(async () => {
    const s = await window.builder.project.snapshot();
    const def = Object.values(s.state.components).find((d) => d.owner === 'project' && d.name === 'Services grid');
    const nodes = Object.values(def.tree.nodes);
    const gallery = nodes.find((n) => n.kind === 'instance' && s.state.components[n.definitionId]?.name === 'Gallery');
    const parent = gallery && nodes.find((n) => n.kind === 'element' && n.children.includes(gallery.id));
    return {
      id: def.id,
      size: nodes.length,
      root: def.tree.rootIds[0],
      parent: parent?.id,
      galleries: nodes.filter((n) => n.kind === 'instance' && s.state.components[n.definitionId]?.name === 'Gallery').length
    };
  });
const designBefore = await design();
assert.equal(designBefore.galleries, 0, 'the component starts without a Gallery');
// ⌘V from the page, with the component's root selected, pastes inside it.
await eventually(async () => assert.ok((await win.locator('.ov-selected').count()) >= 1, 'the component’s design is outlined'));
await win.keyboard.press(`${MOD}+v`);
await eventually(async () => assert.equal((await design()).galleries, 1, 'a Gallery is pasted inside the component'));
assert.ok((await design()).size > designBefore.size, 'its parts are in the component’s design');
assert.equal((await design()).parent, designBefore.root, 'with nothing picked inside it, it goes in the component’s root');
assert.equal(await count('Home', 'Gallery'), 1, 'the page it was copied from is unchanged');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.equal((await design()).galleries, 0, 'one Undo takes it out of the component again'));
// The Layers menu of the component's own root offers Paste, and the paste lands inside the component too.
await win.locator('[role="tree"][aria-label="Layers"] .list-item', { hasText: 'Services grid' }).first().click({ button: 'right' });
await win.locator('[role="menu"]').waitFor();
assert.notEqual(await item('Paste').getAttribute('aria-disabled'), 'true', 'Paste is available on the component’s root');
assert.equal(await win.locator('[role="menu"]').getByRole('menuitem', { name: COPY }).count(), 0, 'Copy is not offered inside a component');
await item('Paste').click();
await eventually(async () => assert.equal((await design()).galleries, 1, 'the menu’s Paste lands inside the component'));
await win.locator('.mode-band-done').click();
await win.locator('.mode-band').waitFor({ state: 'detached' });

step('an element just inserted from the Insert panel answers ⌘C and Backspace, with focus still on its tile (#898)');
await win.locator('.rail [aria-label="Pages"]').click();
await pageRow('Blank').click();
await eventually(async () => assert.deepEqual(await sectionsOn('Blank'), []));
const panel = win.locator('.side-panel-view:not([hidden])');
await win.locator('.rail [aria-label="Insert"]').click();
const basicTile = (name) => panel.locator('.insert-tile.basic', { has: win.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const blankIds = () =>
  win.evaluate(async () => {
    const s = await window.builder.project.snapshot();
    return Object.keys(Object.values(s.state.pages).find((x) => x.title === 'Blank').nodes).sort();
  });
/** Run `act`, wait for it to add to the page, and return the IDs of what it added. */
const inserting = async (what, act) => {
  const before = await blankIds();
  await act();
  const added = await eventually(async () => {
    const now = (await blankIds()).filter((id) => !before.includes(id));
    assert.ok(now.length, `${what} is inserted`);
    return now;
  });
  await panel.locator('.insert-where-done', { hasText: what }).waitFor();
  return added;
};
const present = async (ids) => {
  const now = await blankIds();
  return ids.filter((id) => now.includes(id)).length;
};
let button;
for (const tile of ['2 columns', 'Heading', 'Paragraph', 'Button']) button = await inserting(tile, () => basicTile(tile).click());
const focusedTile = () => win.evaluate(() => document.activeElement?.closest('.insert-tile')?.querySelector('strong')?.textContent ?? null);
assert.equal(await focusedTile(), 'Button', 'focus stays on the tile');
await win.keyboard.press(`${MOD}+c`);
await win.locator('.toast', { hasText: /^Copied Button/ }).waitFor();
await win.keyboard.press('Backspace');
await eventually(async () => assert.equal(await present(button), 0, 'Backspace deletes the Button just inserted'));
// What is selected now was not inserted from this tile: a second Backspace leaves it alone.
const afterDelete = await blankIds();
await win.keyboard.press('Backspace');
await win.waitForTimeout(500);
assert.deepEqual(await blankIds(), afterDelete, 'one Backspace, one delete');
// The keyboard's own insert, and Delete: the same.
await basicTile('Button').focus();
button = await inserting('Button', () => win.keyboard.press('Enter'));
// Another tile never takes what this one inserted: the editor leaves both keys alone there.
await win.evaluate(() => {
  window.keysTaken = [];
  window.addEventListener('keydown', (e) => ['Delete', 'Backspace'].includes(e.key) && window.keysTaken.push(e.defaultPrevented));
});
await basicTile('Paragraph').focus();
await win.keyboard.press('Delete');
await win.keyboard.press('Backspace');
assert.deepEqual(await win.evaluate(() => window.keysTaken), [false, false], 'neither key is the editor’s on another tile');
assert.equal(await present(button), button.length, 'and the Button stays');
await basicTile('Button').focus();
await win.keyboard.press('Delete');
await eventually(async () => assert.equal(await present(button), 0, 'Delete on the tile that inserted it deletes it'));
// Hiding the panel ends it, though the Button is still selected when the panel comes back.
await basicTile('Button').focus();
button = await inserting('Button', () => win.keyboard.press('Enter'));
await win.locator('.rail [aria-label="Insert"]').click();
await panel
  .locator('.insert-tile')
  .first()
  .waitFor({ state: 'hidden' })
  .catch(() => {});
await win.locator('.rail [aria-label="Insert"]').click();
await basicTile('Button').focus();
await win.evaluate(() => (window.keysTaken = []));
await win.keyboard.press('Delete');
assert.deepEqual(await win.evaluate(() => window.keysTaken), [false], 'the tile’s claim ended with the panel hidden');
assert.equal(await present(button), button.length);

step('Copy component in Insert’s Manage menu, then ⌘V on another page, adds a placement of the same design (#3467)');
const definitionCount = () => win.evaluate(async () => Object.keys((await window.builder.project.snapshot()).state.components).length);
/** The definitions of the placements of the component called `name` on the page called `title`. */
const placementsOf = (title, name) =>
  win.evaluate(
    async ([t, n]) => {
      const s = await window.builder.project.snapshot();
      const p = Object.values(s.state.pages).find((x) => x.title === t);
      return Object.values(p.nodes)
        .filter((x) => x.kind === 'instance' && s.state.components[x.definitionId]?.name === n)
        .map((x) => x.definitionId);
    },
    [title, name]
  );
const definitionsBefore = await definitionCount();
// The project's own Services grid, made above (the theme has one of that name too, which Home also places).
const servicesId = await win.evaluate(
  async () =>
    Object.values((await window.builder.project.snapshot()).state.components).find(
      (d) => d.owner === 'project' && d.name === 'Services grid'
    )?.id
);
assert.ok(servicesId, 'the project has its own Services grid');
assert.deepEqual(await placementsOf('Contact', 'Services grid'), [], 'Contact starts without one');
await panel.locator(`.insert-tile[data-key="c:${servicesId}"]`).click({ button: 'right' });
await win.locator('[role="menu"]').waitFor();
await win
  .locator('[role="menu"]')
  .getByRole('menuitem', { name: /^Copy component/ })
  .click();
await win.locator('.toast', { hasText: 'Copied Services grid' }).waitFor();
await win.locator('.rail [aria-label="Pages"]').click();
await pageRow('Contact').click();
await win.locator('.rail [aria-label="Layers"]').click();
await row((await sectionsOn('Contact'))[0]).click({ button: 'right' });
await win.locator('[role="menu"]').waitFor();
assert.notEqual(await item('Paste Services grid').getAttribute('aria-disabled'), 'true', 'the Layers menu says what Paste adds');
await closeMenu();
await win.keyboard.press(`${MOD}+v`);
await eventually(async () =>
  assert.deepEqual(await placementsOf('Contact', 'Services grid'), [servicesId], '⌘V adds one placement of the same definition')
);
assert.equal(await definitionCount(), definitionsBefore, 'and no new definition');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await placementsOf('Contact', 'Services grid'), [], 'one Undo takes it back'));

step('Copy component in the Inspector pastes a theme component as the installed original, from the Layers menu');
await win.locator('.rail [aria-label="Pages"]').click();
await pageRow('Home').click();
await win.locator('.rail [aria-label="Layers"]').click();
await row('Gallery').click();
const [galleryId] = await placementsOf('Home', 'Gallery');
const inspectorComponent = win.locator('.section-head', { hasText: 'Component' });
if ((await inspectorComponent.getAttribute('aria-expanded')) === 'false') await inspectorComponent.click();
await win.getByRole('button', { name: 'Copy component' }).click();
await win.locator('.toast', { hasText: 'Copied Gallery' }).last().waitFor();
await win.locator('.rail [aria-label="Pages"]').click();
await pageRow('Contact').click();
await win.locator('.rail [aria-label="Layers"]').click();
await row((await sectionsOn('Contact'))[0]).click({ button: 'right' });
await win.locator('[role="menu"]').waitFor();
await item('Paste Gallery').click();
await eventually(async () =>
  assert.deepEqual(await placementsOf('Contact', 'Gallery'), [galleryId], 'the theme’s installed Gallery is placed')
);
assert.equal(await definitionCount(), definitionsBefore, 'and no new definition');
await win.keyboard.press(`${MOD}+z`);
await eventually(async () => assert.deepEqual(await placementsOf('Contact', 'Gallery'), []));

step('⌘V adds a section copied in Webflow’s Designer, from the canvas and from the page, and a Copy made here since wins (#5387)');
// What a browser puts on the clipboard as Designer copies a section: its JSON in Chromium's web custom data, beside plain
// text (unit/fixtures/webflow). The author's clipboard, every kind it holds, is kept in the app's main process and put back
// afterwards.
const pickled = readFileSync(new URL('../unit/fixtures/webflow/designer-section.web-custom-data.bin', import.meta.url));
// The editor compares the payload to the one on the clipboard at Copy. Even when the fixture is already
// there, this must be a new section. Replace its root ID, keeping the pickle's UTF-16 lengths intact.
const sectionId = crypto.randomUUID();
const root = pickled.indexOf('6a1f0c2e-3b51-9d1e-4c0a-7f2b8e91a001', 0, 'utf16le');
assert.ok(root >= 0, 'the Designer fixture has its root section');
pickled.write(sectionId, root, 'utf16le');
const marker = `Webflow section ${sectionId}`;
await app.evaluate(async ({ clipboard }) => {
  const kinds = async (item) =>
    Object.fromEntries(
      (
        await Promise.all(
          item.types.map((t) =>
            item.getType(t).then(
              (v) => [t, v],
              () => null
            )
          )
        )
      ).filter(Boolean)
    );
  // Electron 45's clipboard answers asynchronously. A snapshot that can't be taken leaves the text to put back.
  globalThis.__clipboardBefore = {
    text: await clipboard.readText().catch(() => ''),
    items: await clipboard.read().then(
      (items) => Promise.all(items.map(kinds)),
      () => null
    )
  };
  if (!globalThis.__clipboardBefore.items && !globalThis.__clipboardBefore.text)
    throw new Error('Could not save the clipboard before the paste test.');
});
const copyInWebflow = () =>
  app.evaluate(
    async ({ clipboard, ClipboardItem }, { bytes, marker }) => {
      const name =
        { darwin: 'org.chromium.web-custom-data', win32: 'Chromium Web Custom MIME Data Format' }[process.platform] ??
        'chromium/x-web-custom-data';
      await clipboard.write([
        new ClipboardItem({
          [`electron application/osclipboard;format="${name}"`]: new Blob([Buffer.from(bytes, 'base64')]),
          'text/plain': marker
        })
      ]);
    },
    { bytes: pickled.toString('base64'), marker }
  );
/** How many times the page called `title` holds the Designer section's heading. */
const webflowOn = (title) =>
  win.evaluate(async (t) => {
    const s = await window.builder.project.snapshot();
    const p = Object.values(s.state.pages).find((x) => x.title === t);
    return Object.values(p.nodes).filter((n) => n.kind === 'text' && n.text === 'Gardens that grow with you').length;
  }, title);
const site = win.frameLocator('.frame-box iframe');
const webflowHeading = site.getByText('Gardens that grow with you', { exact: true });
try {
  await site.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 30000 });
  await copyInWebflow();
  // A section picked on the page, then the canvas focused: ⌘V is the canvas's.
  await clickPreview(win, site.locator('main h1, main h2').first());
  await win.locator('.ov-chip').first().waitFor();
  await win.locator('.canvas').first().focus();
  await eventually(async () =>
    assert.equal(await win.evaluate(() => !!document.activeElement?.classList.contains('canvas')), true, 'the canvas has the keyboard')
  );
  await win.keyboard.press(`${MOD}+v`);
  await eventually(async () => assert.equal(await webflowOn('Contact'), 1, 'the Webflow section is added from the canvas'));
  await webflowHeading.waitFor();
  await win.locator('.toast', { hasText: 'Added Webflow section' }).first().waitFor();
  await win.keyboard.press(`${MOD}+z`);
  await eventually(async () => assert.equal(await webflowOn('Contact'), 0, 'one Undo takes it back'));
  // The snapshot can arrive before the preview has applied Undo. Paste from the page the author sees.
  await webflowHeading.waitFor({ state: 'detached' });
  await site.locator('html[data-so-editing]').waitFor({ state: 'attached' });
  // With the page in the preview frame focused (a window never shown keeps focus where it was on a click), its keys reach
  // the editor only as the main process hands them on, so they are sent as native input.
  await win.locator('.frame-box iframe').focus();
  assert.ok(await win.evaluate(() => document.activeElement instanceof HTMLIFrameElement), 'the page has the keyboard');
  const nativeKey = async (key) =>
    (await app.browserWindow(win)).evaluate(
      ({ webContents: wc }, { key, mac }) => {
        const modifiers = [mac ? 'meta' : 'control'];
        wc.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers });
        wc.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers });
      },
      { key, mac: process.platform === 'darwin' }
    );
  await nativeKey('v');
  await eventually(async () => assert.equal(await webflowOn('Contact'), 1, 'and from the page in the preview frame'));
  await webflowHeading.waitFor();
  await nativeKey('z');
  await eventually(async () => assert.equal(await webflowOn('Contact'), 0));
  await webflowHeading.waitFor({ state: 'detached' });
  // A section copied here after the Webflow copy is the newer one: ⌘V pastes it, never the Webflow section. Layers is
  // still open from the step before.
  const [first] = await sectionsOn('Contact');
  const before = await count('Contact', first);
  await row(first).click();
  await win.keyboard.press(`${MOD}+c`);
  await win
    .locator('.toast', { hasText: `Copied ${first}` })
    .last()
    .waitFor();
  await win.keyboard.press(`${MOD}+v`);
  await eventually(async () => assert.equal(await count('Contact', first), before + 1, 'the Copy made here is pasted'));
  assert.equal(await webflowOn('Contact'), 0, 'not the older Webflow section');
  await win.keyboard.press(`${MOD}+z`);
  await eventually(async () => assert.equal(await count('Contact', first), before));
} finally {
  await app.evaluate(async ({ clipboard, ClipboardItem }, marker) => {
    // A copy made elsewhere while the test ran belongs to the user.
    if ((await clipboard.readText()) !== marker) return;
    const { text, items } = globalThis.__clipboardBefore;
    const kept = (items ?? []).filter((kinds) => Object.keys(kinds).length);
    if (kept.length) await clipboard.write(kept.map((kinds) => new ClipboardItem(kinds))).catch(() => clipboard.writeText(text));
    else if (text) await clipboard.writeText(text);
    else if (items) await clipboard.clear();
  }, marker);
}

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
cleanup();
console.log('\ncopy-paste: passed');
