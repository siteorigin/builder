// New elements and reusable components at an explicit destination, against the real app (#52). A card made inside a
// grid inserts beside the selected card in that grid, the Insert strip naming the grid before the click, and a
// component made from a whole section still goes beside the page's sections. Insert tiles drag onto the canvas: a
// section before, between and after the page's sections, a basic element between two cards in a grid, each with its
// line and label before release and one Undo after. Aimed inside a section with no place for it, an element still lands
// beside that section, which says why first (#6365). A gap an Order style keeps it out of is refused and says so,
// Escape cancels, and a tile still inserts from the keyboard after a drag.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('insert-destination');
const { app, win, errors } = await launch(WORK);
const frame = await createProject(win, { name: 'Artist profiles', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });
await win.evaluate(() => {
  window.__shownRevisions = [];
  window.addEventListener('message', (e) => {
    if (e.data?.type === 'revisionApplied' && Number.isSafeInteger(e.data.payload?.revision))
      window.__shownRevisions.push(e.data.payload.revision);
  });
});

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
const undo = async () => {
  const r = await win.evaluate(() => window.builder.project.undo());
  assert.equal(r.ok, true);
  await eventually(
    async () =>
      assert.ok(await win.evaluate((at) => window.__shownRevisions.includes(at), r.revision), `the preview has applied Undo ${r.revision}`),
    30000
  );
  return r;
};
/** The newest change History holds (it trims old ones by size, so they are not counted). */
const newest = () =>
  win.evaluate(async () => (await window.builder.project.snapshot()).history.entries.filter((e) => e.applied).at(-1) ?? null);
const panel = win.locator('.side-panel-view:not([hidden])');
const strip = panel.locator('.insert-where-next');
const projectTile = (name) => panel.locator('.insert-tile.project', { has: win.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const sectionTile = (name) =>
  panel.locator('.insert-tile.section', { has: win.locator('strong', { hasText: new RegExp(`^${name}$`) }) }).first();
const basicTile = (name) => panel.locator('.insert-tile.basic', { has: win.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
const dropLabel = win.locator('[data-testid="insert-drop-label"]');
const dropLine = win.locator('[data-testid="insert-drop-line"]');
const dropTarget = win.locator('[data-testid="insert-drop-target"]');
const openInsert = async () => {
  if (!(await panel.locator('.insert-group[data-group="basics"]').isVisible()))
    await win.getByRole('button', { name: 'Insert', exact: true }).click();
  await panel.locator('.insert-group[data-group="basics"]').waitFor();
};

/**
 * A point of an element in the page, in the window, brought into the canvas's view first. The preview is scaled to
 * fit, which Playwright's own boxes for elements in the frame leave out, so the point is the frame's box on screen
 * plus the element's place in the page, scaled.
 */
const pointIn = async (locator, fx, fy, dy = 0) => {
  const view = await win.locator('.canvas-scroll').boundingBox();
  const place = async () => {
    const f = await win.locator('.frame-box iframe').boundingBox();
    const r = await locator.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, width: b.width, height: b.height, vw: window.innerWidth };
    });
    const k = f.width / r.vw;
    return { x: f.x + (r.x + r.width * fx) * k, y: f.y + (r.y + r.height * fy) * k + dy };
  };
  let at = await place();
  if (at.y < view.y + 20 || at.y > view.y + view.height - 20) {
    await win.locator('.canvas-scroll').evaluate((el, dy) => el.scrollBy(0, dy), at.y - (view.y + view.height / 2));
    await win.waitForTimeout(150);
    at = await place();
  }
  return at;
};
/** Select what a chip calls `name` by clicking an element in the page where it shows (see pointIn): each click steps
 *  one level in, from the section. */
const selectIn = async (locator, name) => {
  for (let i = 0; i < 5; i++) {
    const at = await pointIn(locator, 0.5, 0.5);
    await win.mouse.click(at.x, at.y);
    try {
      return await eventually(async () => assert.match((await win.locator('.ov-chip .label').allInnerTexts()).join(' '), name), 1500);
    } catch {
      await win.waitForTimeout(400);
    }
  }
  assert.fail(`${name} is selected; the chip says ${(await win.locator('.ov-chip .label').allInnerTexts()).join(' ')}`);
};

/**
 * Watches for the arrival cue an inserted element's outline shows (#509), from before the insert: it is brief. Keeps
 * where it first showed on screen and how it was drawn then; `arrival()` reads that back.
 */
const watchArrival = () =>
  win.evaluate(() => {
    window.arrivalSeen = null;
    window.arrivalWatch?.disconnect();
    const watch = () => {
      const el = document.querySelector('.ov-selected.arriving');
      if (!el || window.arrivalSeen) return;
      const r = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      window.arrivalSeen = {
        top: r.top,
        bottom: r.bottom,
        first: el === document.querySelector('.ov-selected'),
        animation: css.animationName,
        background: css.backgroundColor
      };
    };
    window.arrivalWatch = new MutationObserver(watch);
    window.arrivalWatch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  });
const arrival = () =>
  eventually(async () => {
    const seen = await win.evaluate(() => window.arrivalSeen);
    assert.ok(seen, 'the outline arrives with the cue');
    assert.ok(seen.first, 'on the first outline of the selection');
    return seen;
  }, 30000);

step('Artist profiles: two sections, the first holding a grid with one Exhibitor card');
await win.getByRole('radio', { name: 'Desktop', exact: true }).first().click();
const pageId = (await snapshot()).site.homePageId;
const owner = { kind: 'page', id: pageId };
const home = async () => (await snapshot()).pages[pageId];
const [{ nodeId: first }, { nodeId: second }] = await apply(
  [
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' },
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }
  ],
  'Insert sections'
);
const [{ nodeId: grid }] = await apply(
  [{ type: 'node.insert', owner, parentId: first, slot: 'content', primitive: 'grid' }],
  'Insert grid'
);
const [{ nodeId: stack }] = await apply([{ type: 'node.insert', owner, parentId: grid, primitive: 'stack' }], 'Insert stack');
await apply(
  [
    { type: 'node.insert', owner, parentId: stack, primitive: 'paragraph', text: 'Hall A, stand 12' },
    { type: 'node.insert', owner, parentId: second, slot: 'content', primitive: 'heading', text: 'See you there' }
  ],
  'Fill sections'
);
const [{ nodeId: card, definitionId: cardDef }] = await apply(
  [{ type: 'component.createFromNode', owner, nodeId: stack, name: 'Exhibitor card' }],
  'Create Exhibitor card'
);
assert.equal((await snapshot()).components[cardDef].insertAs, 'element', 'a card made inside a grid inserts as an element');
await frame.locator('p', { hasText: 'Hall A, stand 12' }).first().waitFor();

step('with the card selected, its tile names the grid before the click, and inserts a second card there');
await selectIn(frame.locator('p', { hasText: 'Hall A, stand 12' }).first(), /Exhibitor card/);
await openInsert();
await projectTile('Exhibitor card').hover();
await eventually(async () =>
  assert.match(
    (await strip.innerText()).replace(/\s+/g, ' ').trim(),
    /^Exhibitor card (goes )?after Exhibitor card in Grid$/i,
    'the strip names the grid the card goes into'
  )
);
assert.equal(await strip.locator('.tgt').innerText(), 'Exhibitor card in Grid', 'and shows it');
const rootsBefore = (await home()).rootIds;
const before = await newest();
await projectTile('Exhibitor card').click();
await eventually(async () => {
  const page = await home();
  assert.equal(page.nodes[grid].children.length, 2, 'the grid holds two cards');
  assert.equal(page.nodes[grid].children[0], card, 'the first card is where it was');
  assert.equal(page.nodes[page.nodes[grid].children[1]].definitionId, cardDef, 'the second is a placement of the card');
  assert.deepEqual(page.rootIds, rootsBefore, 'nothing new at the top of the page');
});
assert.notEqual((await newest()).id, before?.id);
assert.equal((await newest()).label, 'Insert Exhibitor card on Home', 'one change');
await panel.locator('.insert-where-done', { hasText: 'Exhibitor card' }).waitFor();
await win.screenshot({ path: join(SHOTS, 'insert-destination-card.png') });
await undo();
await eventually(async () => assert.deepEqual((await home()).nodes[grid].children, [card], 'one Undo takes the second card away'));

step('a component made from a whole section still goes after the section holding the selection');
const [{ nodeId: band, definitionId: bandDef }] = await apply(
  [{ type: 'component.createFromNode', owner, nodeId: second, name: 'Closing band' }],
  'Create Closing band'
);
assert.equal((await snapshot()).components[bandDef].insertAs, 'section');
await selectIn(frame.locator('p', { hasText: 'Hall A, stand 12' }).first(), /Exhibitor card/);
await openInsert();
// Away from the tiles, the strip follows the one with keyboard focus.
await win.mouse.move(5, 500);
await projectTile('Closing band').focus();
await eventually(async () =>
  assert.match(
    (await strip.innerText()).replace(/\s+/g, ' ').trim(),
    /^Closing band (goes )?after Section/i,
    'the strip says it goes after the section'
  )
);
await projectTile('Closing band').click();
await eventually(async () => {
  const page = await home();
  assert.equal(page.rootIds.length, 3);
  assert.equal(page.rootIds[0], first);
  assert.equal(page.nodes[page.rootIds[1]].definitionId, bandDef, 'the new band is right after the first section');
  assert.equal(page.rootIds[2], band);
  assert.deepEqual(page.nodes[grid].children, [card], 'and not in the grid');
});
await undo();
await eventually(async () => assert.deepEqual((await home()).rootIds, [first, band]));

/** Press on a tile and move it a little, so it is dragged rather than clicked. */
const pickUp = async (tile) => {
  await tile.scrollIntoViewIfNeeded();
  const t = await tile.boundingBox();
  await win.mouse.move(t.x + t.width / 2, t.y + t.height / 2);
  await win.mouse.down();
  await win.mouse.move(t.x + t.width / 2 + 12, t.y + t.height / 2 + 4, { steps: 3 });
};
const dragTo = async (tile, locator, fx, fy, dy = 0) => {
  await pickUp(tile);
  const at = await pointIn(locator, fx, fy, dy);
  await win.mouse.move(at.x, at.y, { steps: 12 });
};
const firstBox = frame.locator(`[data-so-ctx="page:${pageId}"][data-so-node="${first}"] section`).first();
const bandBox = frame.locator(`[data-so-ctx$="|${band}"] section`).first();

step('Gallery drags before, between and after the two sections, each in one change');
await openInsert();
for (const [where, locator, fy, index, label] of [
  ['before', firstBox, 0.15, 0, /Gallery at the top of Home/],
  ['between', firstBox, 0.85, 1, /Gallery after Section/],
  ['after', bandBox, 0.85, 2, /Gallery after Closing band/]
]) {
  const roots = (await home()).rootIds;
  const changes = await newest();
  await dragTo(sectionTile('Gallery'), locator, 0.5, fy);
  await eventually(async () => assert.match(await dropLabel.innerText(), label, `the label says where Gallery goes (${where})`));
  assert.ok(await dropLine.isVisible(), `a line shows the gap (${where})`);
  if (where === 'between') await win.screenshot({ path: join(SHOTS, 'insert-destination-drag-section.png') });
  await watchArrival();
  await win.mouse.up();
  await eventually(async () => {
    const page = await home();
    assert.equal(page.rootIds.length, 3, `Gallery is added (${where})`);
    assert.deepEqual(
      page.rootIds.filter((_, i) => i !== index),
      roots,
      `the other sections keep their order (${where})`
    );
    assert.equal(
      (await snapshot()).components[page.nodes[page.rootIds[index]].definitionId]?.name,
      'Gallery',
      `Gallery is ${where} the sections`
    );
  });
  assert.notEqual((await newest()).id, changes?.id);
  assert.equal((await newest()).label, 'Insert Gallery on Home', `one change (${where})`);
  assert.equal(await dropLabel.count(), 0, 'the drop indicator goes away');
  // Dropped where it shows: its outline arrives with the cue there too.
  assert.equal((await arrival()).animation, 'ov-arrive', `the dropped Gallery arrives with the cue (${where})`);
  const insertedId = (await home()).rootIds[index];
  const undone = await undo();
  assert.equal(undone.ok, true);
  await eventually(async () => assert.deepEqual((await home()).rootIds, roots, `one Undo takes it away (${where})`));
  // Undo can switch the route back to plain HTML and reload the frame. A blank or
  // server-rendered document has no Gallery either, but cannot answer the next drag.
  await eventually(async () => {
    assert.equal(await frame.locator(`[data-so-node="${insertedId}"]`).count(), 0, `the preview has also taken Gallery away (${where})`);
    assert.ok(await firstBox.evaluate((el) => el.ownerDocument.documentElement.hasAttribute('data-so-editing')), 'the page takes edits');
  });
}

step('a Paragraph drags between two cards in the grid');
const [{ nodeId: card2 }] = await apply([{ type: 'node.insert', owner, parentId: grid, definitionId: cardDef }], 'Insert second card');
const secondCard = frame.locator(`[data-so-ctx$="|${card2}"]`).first();
await secondCard.waitFor();
{
  const changes = await newest();
  await dragTo(basicTile('Paragraph'), secondCard, 0.15, 0.5);
  await eventually(async () =>
    assert.match(await dropLabel.innerText(), /Paragraph after Exhibitor card in Grid/, 'the label names the grid')
  );
  assert.ok(await dropTarget.isVisible(), 'the grid is outlined');
  assert.ok(await dropLine.isVisible(), 'a line shows the gap between the cards');
  await win.screenshot({ path: join(SHOTS, 'insert-destination-drag-element.png') });
  await win.mouse.up();
  await eventually(async () => {
    const page = await home();
    const kids = page.nodes[grid].children;
    assert.equal(kids.length, 3, 'the paragraph is in the grid');
    assert.deepEqual([kids[0], kids[2]], [card, card2], 'between the two cards');
    assert.equal(page.nodes[kids[1]].kind, 'text', 'and it is a paragraph');
  });
  assert.notEqual((await newest()).id, changes?.id);
  assert.equal((await newest()).label, 'Insert Paragraph on Home', 'one change');
  // Focus is still on the tile dragged from, which takes Delete for what the drop selected (#898).
  await win.locator('.toast', { hasText: 'Added Paragraph' }).first().waitFor();
  assert.ok(await basicTile('Paragraph').evaluate((el) => el === document.activeElement), 'focus stays on the tile');
  await win.keyboard.press('Delete');
  await eventually(async () => assert.deepEqual((await home()).nodes[grid].children, [card, card2], 'Delete takes the dropped Paragraph'));
  await undo();
  await eventually(async () => assert.equal((await home()).nodes[grid].children.length, 3, 'one Undo puts it back'));
  await undo();
  await eventually(async () => assert.deepEqual((await home()).nodes[grid].children, [card, card2], 'one Undo takes it away'));
}

step('the Exhibitor card drags between the two cards, and a Paragraph between sections gets a Section of its own');
{
  const roots = (await home()).rootIds;
  await dragTo(projectTile('Exhibitor card'), secondCard, 0.15, 0.5);
  await eventually(async () => assert.match(await dropLabel.innerText(), /Exhibitor card after Exhibitor card in Grid/));
  await win.mouse.up();
  await eventually(async () => {
    const page = await home();
    const kids = page.nodes[grid].children;
    assert.equal(kids.length, 3, 'a third card is in the grid');
    assert.deepEqual([kids[0], kids[2]], [card, card2], 'between the two cards');
    assert.equal(page.nodes[kids[1]].definitionId, cardDef, 'a placement of the card');
    assert.deepEqual(page.rootIds, roots, 'nothing new at the top of the page');
  });
  await undo();
  await eventually(async () => assert.deepEqual((await home()).nodes[grid].children, [card, card2]));

  // Just inside the first section's bottom edge: between the sections.
  const before = await home();
  await dragTo(basicTile('Paragraph'), firstBox, 0.5, 1, -3);
  await eventually(async () =>
    assert.match(await dropLabel.innerText(), /Paragraph in a new section after Section/, 'the label says a new section holds it')
  );
  await win.mouse.up();
  await eventually(async () => {
    const page = await home();
    assert.equal(page.rootIds.length, roots.length + 1);
    const wrapper = page.nodes[page.rootIds[1]];
    assert.equal((await snapshot()).components[wrapper.definitionId]?.componentId, 'layout.section', 'a new Section after the first');
    assert.equal(page.nodes[wrapper.slots.content[0]].kind, 'text', 'holding the paragraph');
  });
  assert.equal((await newest()).label, 'Insert Paragraph on Home');
  await undo();
  await eventually(async () => assert.deepEqual(await home(), before, 'one Undo takes both away'));
}

step('a Paragraph aimed inside a section with no place for it says why, dragged or with a part of it selected (#6365)');
{
  const why = 'Closing band has no place for extra content';
  const reason = win.locator('[data-testid="insert-drop-closed"]');
  const before = await home();
  const at = before.rootIds.indexOf(band);
  await dragTo(basicTile('Paragraph'), bandBox, 0.5, 0.7);
  await eventually(async () => {
    assert.match(await dropLabel.innerText(), /Paragraph in a new section after Closing band/, 'the label keeps the place');
    assert.equal((await reason.innerText()).trim(), why);
  });
  assert.ok(await dropLine.isVisible(), 'the line still shows where it lands');
  await win.screenshot({ path: join(SHOTS, 'insert-destination-closed-drag.png') });
  // Over a Section, which takes it, there is nothing to explain.
  const open = await pointIn(secondCard, 0.15, 0.5);
  await win.mouse.move(open.x, open.y, { steps: 12 });
  await eventually(async () => {
    assert.match(await dropLabel.innerText(), /Paragraph after Exhibitor card in Grid/);
    assert.equal(await reason.count(), 0, 'no reason over a Section');
  });
  const back = await pointIn(bandBox, 0.5, 0.7);
  await win.mouse.move(back.x, back.y, { steps: 12 });
  await reason.waitFor();
  await win.mouse.up();
  await eventually(async () => {
    const page = await home();
    assert.equal(page.rootIds.length, before.rootIds.length + 1);
    assert.equal(page.rootIds[at], band, 'in a Section of its own after the band');
  });
  await undo();
  await eventually(async () => assert.deepEqual(await home(), before));

  await selectIn(bandBox, /Closing band/);
  await openInsert();
  await basicTile('Paragraph').hover();
  await eventually(async () => {
    const said = (await strip.innerText()).replace(/\s+/g, ' ').trim();
    assert.match(said, /^Paragraph New section after Closing band No place for more inside$/i, 'the strip names the place, then why');
  });
  await win.screenshot({ path: join(SHOTS, 'insert-destination-closed-strip.png') });
  await panel.getByRole('combobox', { name: 'Search items to add' }).fill('Paragraph');
  await eventually(async () => {
    assert.match(await strip.innerText(), /No place for more inside/, 'in search too');
    assert.equal(await strip.getAttribute('aria-label'), `Add Paragraph in a new section after Closing band. ${why}.`);
  });
  assert.ok(await strip.locator('.why').evaluate((el) => el.scrollWidth <= el.clientWidth), 'shown whole');
  await win.screenshot({ path: join(SHOTS, 'insert-destination-closed-search.png') });
  await panel.getByRole('combobox', { name: 'Search items to add' }).fill('');
  // Off the tiles, a group of elements says it as a group.
  await win.mouse.move(690, 30);
  await panel.locator('.insert-body').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await eventually(async () =>
    assert.match(await strip.innerText(), /^Elements\s+New section after\s+Closing band\s+No place for more inside$/)
  );
  await win.screenshot({ path: join(SHOTS, 'insert-destination-closed-group.png') });
  // Under the confirmation of a section just added, the next element's line says it too.
  await projectTile('Closing band').click();
  await panel.locator('.insert-where.added').waitFor();
  await basicTile('Paragraph').hover();
  await eventually(async () =>
    assert.match((await strip.innerText()).replace(/\s+/g, ' ').trim(), /^Next: new section after Closing band \(no place inside\)$/)
  );
  await win.screenshot({ path: join(SHOTS, 'insert-destination-closed-next.png') });
  await undo();
  await eventually(async () => assert.deepEqual(await home(), before));
}

step('a press that is dragged back to its own tile adds nothing');
{
  const page = await home();
  const changes = await newest();
  await dragTo(basicTile('Heading'), firstBox, 0.5, 0.5);
  await dropLabel.waitFor();
  const t = await basicTile('Heading').boundingBox();
  await win.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 8 });
  await win.mouse.up();
  await win.waitForTimeout(400);
  assert.deepEqual(await home(), page, 'nothing is added');
  assert.equal((await newest())?.id, changes?.id);
}

step('a gap an Order style keeps it out of is refused, and says why');
const [{ nodeId: row }] = await apply([{ type: 'node.insert', owner, parentId: first, slot: 'content', primitive: 'row' }], 'Insert row');
const [{ nodeId: one }, { nodeId: two }] = await apply(
  [
    { type: 'node.insert', owner, parentId: row, primitive: 'paragraph', text: 'Shown second' },
    { type: 'node.insert', owner, parentId: row, primitive: 'paragraph', text: 'Shown first' }
  ],
  'Fill row'
);
await apply([{ type: 'node.setStyle', owner, nodeId: one, scope: 'base', property: 'order', value: 1 }], 'Order');
await eventually(
  async () =>
    assert.ok(
      await win.evaluate(
        (at) => window.__shownRevisions.includes(at),
        (await win.evaluate(() => window.builder.project.snapshot())).revision
      ),
      'the preview has applied the Order style'
    ),
  30000
);
const shownLast = frame.locator('p', { hasText: 'Shown second' }).first();
await shownLast.waitFor();
{
  const page = await home();
  const changes = await newest();
  await dragTo(basicTile('Paragraph'), shownLast, 0.9, 0.5);
  await eventually(async () => assert.match(await dropLabel.innerText(), /Can’t place Paragraph here/, 'the label refuses the spot'));
  assert.equal(await dropLine.count(), 0, 'no line shows there');
  assert.match(await dropTarget.getAttribute('class'), /refused/, 'the row is outlined as refused');
  await win.screenshot({ path: join(SHOTS, 'insert-destination-refused.png') });
  await win.mouse.up();
  await win.locator('.toast', { hasText: 'Paragraph wasn’t added: An Order style' }).waitFor();
  assert.deepEqual(await home(), page, 'nothing is added');
  assert.equal((await newest())?.id, changes?.id, 'and nothing is recorded');
  assert.deepEqual(page.nodes[row].children, [one, two]);
}

step('Escape cancels a drag; a tile still inserts from the keyboard afterwards');
{
  const page = await home();
  await dragTo(sectionTile('Gallery'), firstBox, 0.5, 0.85);
  await dropLabel.waitFor();
  await win.keyboard.press('Escape');
  await dropLabel.waitFor({ state: 'detached' });
  await win.mouse.up();
  await win.waitForTimeout(300);
  assert.deepEqual(await home(), page, 'Escape adds nothing');
  await selectIn(frame.locator('p', { hasText: 'Shown second' }).first(), /^Text$/);
  await openInsert();
  await basicTile('Heading').focus();
  await win.keyboard.press('Enter');
  await eventually(async () => {
    const page = await home();
    const kids = page.nodes[row].children;
    assert.equal(kids.length, 3, 'Enter on a tile adds it');
    assert.deepEqual([kids[0], kids[2]], [one, two], 'right after the selected paragraph');
    assert.equal(page.nodes[kids[1]].kind, 'text', 'a heading');
  });
}

step('a Gallery inserted at the end of a tall page is scrolled to as the page mounts it, and its outline arrives with a cue (#509)');
{
  // What the editor draws for an element of the page: the frame's box on screen plus the element's place, scaled.
  const drawn = (id) => frame.locator(`[data-so-node="${id}"] section, [data-so-ctx$="|${id}"] section`).first();
  const onScreen = async (locator) => {
    const f = await win.locator('.frame-box iframe').boundingBox();
    const r = await locator.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { y: b.y, height: b.height, vw: window.innerWidth };
    });
    const k = f.width / r.vw;
    return { top: f.y + r.y * k, bottom: f.y + (r.y + r.height) * k };
  };
  const tall = await apply(
    [0, 1, 2].map(() => ({ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' })),
    'Insert tall sections'
  );
  await apply(
    [
      ...tall.map(({ nodeId }) => ({ type: 'node.setStyle', owner, nodeId, scope: 'base', property: 'minHeight', value: '1000px' })),
      { type: 'node.insert', owner, parentId: tall[2].nodeId, slot: 'content', primitive: 'paragraph', text: 'Far down the page' }
    ],
    'Make them tall'
  );
  const lastTall = drawn(tall[2].nodeId);
  await eventually(async () =>
    assert.ok((await lastTall.evaluate((el) => el.getBoundingClientRect().height)) >= 1000, 'the sections are tall')
  );
  // Text in the last section selected, so a section goes after that section, at the end; then the page back at its top.
  const farDown = frame.locator('p', { hasText: 'Far down the page' }).first();
  await farDown.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await selectIn(farDown, /^Text$/);
  const frameBody = frame.locator('body');
  await frameBody.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  assert.equal(await frameBody.evaluate(() => window.scrollY), 0);
  await watchArrival();
  const roots = (await home()).rootIds;
  await openInsert();
  await sectionTile('Gallery').click();
  let added = null;
  await eventually(async () => {
    const page = await home();
    assert.equal(page.rootIds.length, roots.length + 1, 'Gallery is added');
    added = page.rootIds.at(-1);
    assert.equal((await snapshot()).components[page.nodes[added].definitionId]?.name, 'Gallery', 'at the end of the page');
  });
  // Without a click on Show: the page scrolls down to it once the site has mounted it.
  const gallery = drawn(added);
  await eventually(async () => {
    const v = await gallery.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: window.innerHeight, y: window.scrollY };
    });
    assert.ok(v.top + v.y >= v.height, 'Gallery starts below the frame’s viewport at the top of the page');
    assert.ok(v.y > 0, `the page scrolled down to Gallery (scrollY ${v.y})`);
    assert.ok(v.top >= 0 && v.top < v.height && v.bottom > 0, `Gallery shows in the frame (top ${v.top} of ${v.height})`);
  });
  // Selected and outlined where it shows, and the outline arrived with the cue there.
  await eventually(async () =>
    assert.match((await win.locator('.ov-chip .label').allInnerTexts()).join(' '), /Gallery/, 'Gallery is selected')
  );
  // Both measured afresh each time: the page may still be scrolling smoothly to it.
  await eventually(async () => {
    const at = await onScreen(gallery);
    const o = await win.locator('.ov-box.ov-selected').first().boundingBox();
    assert.ok(o && Math.abs(o.y - at.top) < 12, `the outline is on Gallery (${o?.y} vs ${at.top})`);
  });
  const seen = await arrival();
  // Drawn as the cue (its own animation, not the plain outline), as Gallery comes into the frame's view (the page may
  // still be scrolling to it), never off-screen.
  assert.equal(seen.animation, 'ov-arrive', 'the cue is animated');
  const f = await win.locator('.frame-box iframe').boundingBox();
  assert.ok(
    seen.top < f.y + f.height && seen.bottom > f.y,
    `the cue starts in view (${seen.top}-${seen.bottom} in ${f.y}-${f.y + f.height})`
  );
  await win.screenshot({ path: join(SHOTS, 'insert-destination-arrival.png') });
  // It is brief.
  await eventually(async () => assert.equal(await win.locator('.ov-selected.arriving').count(), 0, 'the cue ends'), 4000);

  // With reduced motion, the next one arrives with the same highlight held still, for as long.
  await win.emulateMedia({ reducedMotion: 'reduce' });
  await watchArrival();
  const count = (await home()).rootIds.length;
  await sectionTile('Gallery').click();
  await eventually(async () => assert.equal((await home()).rootIds.length, count + 1, 'a second Gallery is added'));
  const still = await arrival();
  assert.equal(still.animation, 'none', 'without motion');
  assert.notEqual(still.background, 'rgba(0, 0, 0, 0)', `but with its wash (${still.background})`);
  await eventually(async () => assert.equal(await win.locator('.ov-selected.arriving').count(), 0, 'and it ends'), 4000);
  await win.emulateMedia({ reducedMotion: 'no-preference' });
}

step('a click on a tile names the page in History, and the confirmation’s Undo takes back its own insert of two the same (#199)');
{
  await openInsert();
  const count = (await home()).rootIds.length;
  await sectionTile('Gallery').click();
  await eventually(async () => assert.equal((await home()).rootIds.length, count + 1, 'Gallery is added'));
  const first = await newest();
  assert.equal(first.label, 'Insert Gallery on Home', 'History names the page it went on');
  const afterFirst = (await home()).rootIds;
  await sectionTile('Gallery').click();
  await eventually(async () => assert.equal((await home()).rootIds.length, count + 2, 'a second Gallery is added'));
  const second = await newest();
  assert.notEqual(second.id, first.id, 'each insert is its own change, with the same label');
  assert.equal(second.label, first.label);
  const confirmUndo = panel.locator('.insert-where.added .insert-undo');
  await confirmUndo.waitFor();
  await confirmUndo.click();
  await eventually(async () =>
    assert.deepEqual((await home()).rootIds, afterFirst, 'the confirmation’s Undo takes away the second, and only it')
  );
  assert.equal((await newest()).id, first.id, 'the first insert stays applied');
}

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\ninsert-destination: all checks passed');
