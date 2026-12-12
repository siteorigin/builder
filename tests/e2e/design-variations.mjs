// Design Variations (#5175), as the issue verifies it: a conversation forked into branches with designs of their own,
// compared side by side as live pages from each branch's head (#5172) on the one preview server, over the centre
// between the sidebars with the chat open and usable beside them. The width, scroll and branch switches reach every
// artboard; a follow-up sent from a branch's artboard updates that artboard live; Escape goes back to the single canvas.
// Then (#5177) a branch's whole design is applied to the canvas and undone, and colours picked from one branch and a
// section with its image from another are applied as a step each, every branch adopted from keeping its head.
// Then (#5408), a pinch over an artboard's page zooms the stage, and a card renames its branch and hides it. Last
// (#5435), a branch is promoted to the conversation its family started from, the other variation archived with it,
// and the notice's Undo takes its design back off that conversation.
// A scripted model drives the app's real adapter and orchestrator.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Session } from '../driver/session.ts';
import { eventually, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('design-variations');
const session = new Session({ parentDir: WORK });
let passed = false;
let n = 0;

const call = (op, args, extra = {}) => session.call({ v: 1, id: `r${++n}`, op, ...(args ? { args } : {}), ...extra });
const explain = (reply) => (reply.ok ? '' : `${reply.error.code} ${reply.error.message} ${JSON.stringify(reply.error.details ?? {})}`);
const ok = async (op, args, extra) => {
  const reply = await call(op, args, extra);
  assert.equal(reply.ok, true, `${op} ${JSON.stringify(args ?? {})}: ${explain(reply)}`);
  return reply.result;
};

let latest = 0;
const observe = async (args = {}) => {
  const r = await ok('assistant.observe', args);
  latest = Math.max(latest, r.next);
  return r;
};
const mark = async () => (await observe({ after: latest })).next;
const wait = (runId, after, timeoutMs = 30000) => ok('assistant.wait', { runId, ...(after !== undefined ? { after } : {}) }, { timeoutMs });
const startedBy = (after, text) =>
  eventually(async () => {
    const s = (await observe({ after })).entries.find((e) => e.type === 'run.started' && e.request.text === text);
    assert.ok(s, `a run started for "${text}"`);
    return s;
  }, 15000);
async function send(text) {
  const box = page().getByRole('textbox', { name: 'Message', exact: true });
  await box.fill(text);
  const at = await mark();
  await box.press('Enter');
  return startedBy(at, text);
}
const script = (args) => ok('assistant.script', args);
/** Each branch's design: its own brand colour. */
const TEAL = '#0f766e';
const CORAL = '#e8590c';
const PLUM = '#7e22ce';
const brand = (brandColor) =>
  script({
    steps: [
      // A small model's whole-site run asks for the brand tool first (#5496).
      { tool: 'request_tools', args: { groups: ['brand'] }, status: 'Getting the brand tool' },
      { tool: 'update_site_brand', args: { brandColor }, status: 'Changing the brand colour' },
      { tool: 'finish', args: { message: `The brand colour is ${brandColor} now.` } }
    ]
  });

/**
 * The editor's window. Not the session's bound page: a window the app opens for a run's own checks starts on the
 * editor's address before it goes blank, and the driver binds it meanwhile.
 */
const page = () => session.app.windows().find((w) => w.url().startsWith('app://editor/')) ?? session.page;
/** The chat's request scope set to the whole site, which renaming the site needs. */
async function wholeSite() {
  await page().locator('.composer .scope-chip').click();
  await page()
    .getByRole('menuitemradio', { name: /^Whole site/ })
    .click();
  await eventually(async () => assert.match(await page().locator('.composer .scope-chip').getAttribute('aria-label'), /Whole site/));
}

const stage = () => page().getByTestId('design-variations');
const card = (id) => stage().locator(`.variations-card[data-variation="${id}"]`);
/** The artboard frames on the preview server, by the conversation each shows. */
async function artboard(id) {
  const name = await card(id).locator('iframe').getAttribute('name');
  const frame = page()
    .frames()
    .find((f) => f.name() === name);
  assert.ok(frame, `the frame of ${id}`);
  return frame;
}
/** Whether the artboard's page is styled with `hex` (its branch's brand colour), as its stylesheets have it. */
const styledWith = async (id, hex) =>
  (await artboard(id)).evaluate(
    (c) =>
      [...document.styleSheets].some((sheet) => {
        try {
          return [...sheet.cssRules].some((r) => r.cssText.toLowerCase().includes(c));
        } catch {
          return false;
        }
      }),
    hex
  );
const readyCards = () => stage().locator('.variations-card[data-state="ready"]').count();
const box = async (locator) => {
  const b = await locator.boundingBox();
  assert.ok(b, 'laid out');
  return b;
};

try {
  const started = await session.start({ fixture: 'business-v1' });
  const project = started.session.project;
  assert.ok(project, 'the fixture’s folder');
  // A project opens with the AI closed (#2964): the toolbar's toggle shows it.
  await page().locator('.rail-right [data-rail="ai"]').click();

  step('a design made in a first conversation, and two branches forked from it');
  await wholeSite();
  await brand(TEAL);
  const root = await send('Make the brand colour deep teal');
  assert.equal((await wait(root.runId)).run.status, 'completed');
  const rootId = root.conversationId;
  // No branches yet: the chat offers no comparison.
  assert.equal(await page().locator('[data-design-variations-toggle]').count(), 0);
  const forked = await page().evaluate(async (id) => {
    const key = (await window.builder.project.snapshot()).workspaceKey;
    const coastal = await window.builder.ai.forkConversation(id, key, { title: 'Coastal' });
    const bold = await window.builder.ai.forkConversation(id, key, { title: 'Bold' });
    return [coastal.id, bold.id];
  }, rootId);
  const [coastalId, boldId] = forked;

  step('the Coastal branch given a design of its own');
  // The branches show under the conversation open now, which they were forked from.
  await page()
    .getByRole('button', { name: /^Conversations and branches/ })
    .click();
  await page().locator(`.branch-switcher [data-branch-row="${coastalId}"]`).click();
  await eventually(async () => assert.equal(await page().locator('.chat-title').textContent(), 'Coastal'));
  await wholeSite();
  await brand(CORAL);
  const coastal = await send('Make the brand colour coral');
  assert.equal((await wait(coastal.runId)).run.status, 'completed');
  assert.equal(coastal.conversationId, coastalId);
  // Its family has branches now: the chat offers Design Variations.
  await page().locator('[data-design-variations-toggle]').waitFor();

  step('/compare opens the branches side by side, between the sidebars, the chat beside them');
  const message = page().getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('/compare');
  await message.press('Enter');
  await stage().waitFor();
  await eventually(async () => assert.equal(await readyCards(), 3), 90000);
  assert.deepEqual(
    await stage()
      .locator('.variations-card')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-variation'))),
    [rootId, coastalId, boldId]
  );
  // Each a live page of its branch's design, at its own address on the one preview server.
  assert.equal(await styledWith(rootId, TEAL), true, 'the first conversation’s teal');
  assert.equal(await styledWith(coastalId, CORAL), true, 'Coastal’s coral');
  assert.equal(await styledWith(coastalId, TEAL), false);
  assert.equal(await styledWith(boldId, TEAL), true, 'a fork shows the design it was forked with');
  const urls = await Promise.all([rootId, coastalId, boldId].map(async (id) => (await artboard(id)).url()));
  assert.equal(new Set(urls).size, 3, 'three previews');
  assert.equal(new Set(urls.map((u) => new URL(u).origin)).size, 1, 'on one preview server');
  // Hydrated: the page's own script runs in each.
  for (const id of [rootId, coastalId, boldId]) assert.equal(await (await artboard(id)).evaluate(() => document.readyState), 'complete');
  // The branch the chat has open is the one on the canvas.
  assert.equal(await stage().locator('.variations-card.on-canvas').getAttribute('data-variation'), coastalId);
  // Between the sidebars, the chat open beside it and still taking a message.
  const stageBox = await box(stage());
  const sidebar = await box(page().locator('.side-panel'));
  const chat = await box(page().locator('#editor-ai'));
  assert.ok(stageBox.x >= sidebar.x + sidebar.width - 1, 'clear of the left sidebar');
  assert.ok(stageBox.x + stageBox.width <= chat.x + 1, 'clear of the chat');
  assert.equal(await message.isEditable(), true, 'the chat takes a message beside the stage');
  assert.equal(await page().locator('[data-design-variations-toggle]').getAttribute('aria-pressed'), 'true');
  await page().screenshot({ path: `${SHOTS}/design-variations-stage.png` });

  step('every artboard laid out at the width chosen, and scrolled together');
  await stage().getByRole('radio', { name: 'Phone' }).click();
  await eventually(async () =>
    assert.deepEqual(
      await Promise.all([rootId, coastalId, boldId].map(async (id) => (await artboard(id)).evaluate(() => innerWidth))),
      [390, 390, 390]
    )
  );
  await stage().getByRole('radio', { name: 'Desktop' }).click();
  await eventually(async () => assert.equal(await (await artboard(rootId)).evaluate(() => innerWidth), 1280));
  // The page the author scrolls has their focus (a page on another site keeps its pointer to itself).
  await card(rootId).locator('iframe').focus();
  const tallest = await (await artboard(rootId)).evaluate(() => document.documentElement.scrollHeight - innerHeight);
  const to = Math.min(400, tallest);
  assert.ok(to > 0, 'the page scrolls');
  await (await artboard(rootId)).evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), to);
  await eventually(async () => assert.equal(Math.round(await (await artboard(boldId)).evaluate(() => scrollY)), to));
  await eventually(async () => assert.equal(Math.round(await (await artboard(coastalId)).evaluate(() => scrollY)), to));

  step('a follow-up sent from a branch’s artboard updates that artboard live');
  await card(boldId).getByRole('button', { name: 'Open “Bold” in chat' }).click();
  await eventually(async () => assert.equal(await page().locator('.chat-title').textContent(), 'Bold'));
  await eventually(async () => assert.equal(await stage().locator('.variations-card.on-canvas').getAttribute('data-variation'), boldId));
  await eventually(async () => assert.equal(await page().evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Message'));
  await wholeSite();
  await brand(PLUM);
  const bold = await send('Make the brand colour plum');
  assert.equal((await wait(bold.runId)).run.status, 'completed');
  await eventually(async () => assert.equal(await styledWith(boldId, PLUM), true), 30000);
  assert.equal(await styledWith(rootId, TEAL), true, 'the other branches keep their designs');
  assert.equal(await styledWith(coastalId, CORAL), true);
  await stage().getByRole('radio', { name: 'Dark' }).click();
  await eventually(async () => assert.equal(await stage().getAttribute('data-backdrop'), 'dark'));
  await page().screenshot({ path: `${SHOTS}/design-variations-dark.png` });

  step('Escape goes back to the single canvas');
  // From inside an artboard's page: the first Escape is the page's too, and steps out to the artboard.
  await card(coastalId).locator('iframe').click();
  await eventually(async () => assert.equal(await page().evaluate(() => document.activeElement?.tagName), 'IFRAME'));
  // Pressed and let go of at the main process, as a real key press reaches its forwarder (injected page input never
  // does): the page has the press, and letting it go steps out to the artboard.
  await session.app.evaluate(({ BrowserWindow }, url) => {
    const wc = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url).webContents;
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  }, page().url());
  await eventually(async () =>
    assert.equal(await page().evaluate(() => document.activeElement?.classList.contains('variations-frame')), true)
  );
  assert.equal(await stage().count(), 1, 'still comparing');
  await page().keyboard.press('Escape');
  await stage().waitFor({ state: 'detached' });
  const toggle = page().locator('[data-design-variations-toggle]');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  // The chat's toggle opens it again, and closes it; so does Escape from one of its own controls.
  await toggle.click();
  await stage().waitFor();
  await toggle.click();
  await stage().waitFor({ state: 'detached' });
  await toggle.click();
  await stage().getByLabel('Page').focus();
  await page().keyboard.press('Escape');
  await stage().waitFor({ state: 'detached' });
  await page().locator('.canvas-holder').waitFor();
  assert.equal(await page().locator('.canvas-holder').getAttribute('inert'), null, 'the canvas takes input again');

  step('a branch’s whole design applies to the canvas, and one Undo takes it back');
  /** Each conversation's branch head, as History has it on disk. */
  const heads = () => {
    const h = JSON.parse(readFileSync(join(project, '.siteorigin', 'history', 'history.json'), 'utf8'));
    return Object.fromEntries(Object.entries(h.branches ?? {}).map(([id, b]) => [id, b.head]));
  };
  const snapshot = () => page().evaluate(() => window.builder.project.snapshot());
  const canvasHas = async (hex) =>
    JSON.stringify((await snapshot()).state.tokens)
      .toLowerCase()
      .includes(hex);
  const undoFromToast = async () => {
    await page().locator('.toast').getByRole('button', { name: 'Undo' }).last().click();
  };
  const use = async (id, item) => {
    await card(id).locator('[data-variations-adopt]').click();
    await page().getByRole('menu').getByRole('menuitem', { name: item }).click();
  };
  await toggle.click();
  await stage().waitFor();
  await eventually(async () => assert.equal(await readyCards(), 3), 90000);
  assert.equal(await canvasHas(PLUM), true, 'Bold’s plum on the canvas');
  // The branch on the canvas has nothing to take onto it: its card offers no Use, its badge says it is on the canvas.
  assert.equal(await card(boldId).locator('[data-variations-adopt]').count(), 0);
  const before = heads();
  await use(coastalId, /Apply whole design/);
  await page().getByRole('button', { name: 'Apply design' }).click();
  await eventually(async () => assert.equal(await canvasHas(CORAL), true));
  // The open conversation's branch moves to it, and its artboard with it; Coastal's and the first one's stay.
  await eventually(async () => assert.equal(await styledWith(boldId, CORAL), true), 30000);
  assert.equal(heads()[coastalId], before[coastalId]);
  assert.equal(heads()[rootId], before[rootId]);
  assert.notEqual(heads()[boldId], before[boldId]);
  await page().screenshot({ path: `${SHOTS}/design-variations-applied.png` });
  await undoFromToast();
  await eventually(async () => assert.equal(await canvasHas(PLUM), true));
  await eventually(async () => assert.equal(await styledWith(boldId, PLUM), true), 30000);
  assert.equal(await canvasHas(CORAL), false);

  step('colors picked from one branch and a section with its image from another apply as one step each, both branches kept');
  // The first conversation's branch is given a section showing an image of its own, made with its design on the canvas
  // (opening a conversation puts its design there, #5170); opening Bold again puts Bold's back, without the section.
  await card(rootId).locator('[data-variations-chat]').click();
  await eventually(async () => assert.equal(await stage().locator('.variations-card.on-canvas').getAttribute('data-variation'), rootId));
  await eventually(async () => assert.equal(await canvasHas(TEAL), true));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  mkdirSync(join(project, 'static', 'assets'), { recursive: true });
  writeFileSync(join(project, 'static', 'assets', 'shore-5a6b7c8d.png'), png);
  const home = (await snapshot()).state.site.homePageId;
  const owner = { kind: 'page', id: home };
  const shore = {
    id: 'a_e2eshore',
    name: 'Shore',
    file: 'static/assets/shore-5a6b7c8d.png',
    mime: 'image/png',
    bytes: png.length,
    width: 1,
    height: 1,
    hash: '5a6b7c8d',
    kind: 'image',
    createdAt: new Date().toISOString()
  };
  const made = await page().evaluate(
    (ops) => window.builder.project.apply({ operations: ops }, { label: 'Shore section' }),
    [
      { type: 'asset.add', asset: shore },
      { type: 'node.insert', owner, parentId: null, index: 0, newNodeId: 'n_e2eshore', componentId: 'layout.section' },
      { type: 'node.insert', owner, parentId: 'n_e2eshore', slot: 'content', newNodeId: 'n_e2eshorepic', primitive: 'image' },
      { type: 'node.setContent', owner, nodeId: 'n_e2eshorepic', field: 'image', value: { assetId: 'a_e2eshore', alt: 'The shore' } }
    ]
  );
  assert.equal(made.ok, true, explain({ ok: made.ok, error: made.error ?? {} }));
  await card(boldId).locator('[data-variations-chat]').click();
  await eventually(async () => assert.equal(await stage().locator('.variations-card.on-canvas').getAttribute('data-variation'), boldId));
  await eventually(async () => assert.equal(await canvasHas(PLUM), true));
  assert.equal((await snapshot()).state.assets.assets.a_e2eshore, undefined);
  const kept = heads();

  // Coastal's colors, every one of them. Bold changed its brand too since the two branched, so that change is marked as
  // made in both, and ticking all colors leaves it out (#5437): each is ticked on its own.
  await use(coastalId, /Choose changes/);
  const dialog = page().getByRole('dialog', { name: /^Choose changes from/ });
  await dialog.getByRole('button', { name: 'Show colors changes' }).click();
  const brandRow = dialog.locator('[data-adopt-style="color.brand"]');
  assert.equal(await brandRow.getAttribute('data-adopt-side'), 'both');
  assert.equal(await brandRow.locator('.badge').textContent(), 'Changed in both');
  for (const row of await dialog.locator('[data-adopt-group="color"] [data-adopt-style] input').all()) await row.check();
  await dialog.locator('[data-adopt-apply]').click();
  await dialog.waitFor({ state: 'detached' });
  await eventually(async () => assert.equal(await canvasHas(CORAL), true));

  // Then the first conversation's section alone: its image comes with it, and none of its colors.
  await use(rootId, /Choose changes/);
  await dialog.locator('[data-adopt-section="n_e2eshore"] input').check();
  // Before it is applied, the list says the image comes with it.
  await eventually(async () =>
    assert.match((await dialog.locator('[data-adopt-check]').textContent()) ?? '', /“Shore” from the media library/)
  );
  await page().screenshot({ path: `${SHOTS}/design-variations-choose.png` });
  await dialog.locator('[data-adopt-apply]').click();
  await dialog.waitFor({ state: 'detached' });
  await eventually(async () => assert.equal((await snapshot()).state.pages[home].rootIds[0], 'n_e2eshore'));
  const after = (await snapshot()).state;
  assert.equal(after.assets.assets.a_e2eshore?.file, shore.file, 'its image came with it');
  assert.equal(await canvasHas(CORAL), true, 'Coastal’s colors stay');
  assert.equal(await canvasHas(TEAL), false, 'none of the first conversation’s colors came');
  assert.equal(heads()[coastalId], kept[coastalId], 'Coastal keeps its head');
  assert.equal(heads()[rootId], kept[rootId], 'the first conversation keeps its head');
  await eventually(async () => assert.equal(await styledWith(boldId, CORAL), true), 30000);
  // One Undo takes back the section and its image, leaving the colors.
  await undoFromToast();
  await eventually(async () => assert.notEqual((await snapshot()).state.pages[home].rootIds[0], 'n_e2eshore'));
  assert.equal((await snapshot()).state.assets.assets.a_e2eshore, undefined);
  assert.equal(await canvasHas(CORAL), true);

  step('a pinch over an artboard’s page zooms the stage, and a card renames its branch and hides it from the stage');
  const zoomBar = stage().getByRole('group', { name: 'Stage zoom' });
  const level = async () => Number(((await zoomBar.locator('.variations-zoom-level').textContent()) ?? '').replace('%', ''));
  await zoomBar.getByRole('button', { name: 'Fit' }).click();
  const fitted = await level();
  const over = await box(card(coastalId).locator('iframe'));
  // Turned at the main process with Ctrl held, as a trackpad's pinch arrives: it reaches the page's own document, never
  // the editor's, and its bridge hands it to the stage.
  await session.app.evaluate(
    ({ BrowserWindow }, { url, x, y }) => {
      const wc = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url).webContents;
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: 120, modifiers: ['control'] });
    },
    { url: page().url(), x: Math.round(over.x + over.width / 2), y: Math.round(over.y + over.height / 2) }
  );
  await eventually(async () => assert.notEqual(await level(), fitted));
  assert.equal(await zoomBar.getByRole('button', { name: 'Fit' }).getAttribute('aria-pressed'), 'false');
  await page().screenshot({ path: `${SHOTS}/design-variations-pinched.png` });
  await zoomBar.getByRole('button', { name: 'Fit' }).click();
  // Renamed from its card: the card, and the lists, show the new name.
  await card(rootId).locator('[data-variations-more]').click();
  await page().getByRole('menu').getByRole('menuitem', { name: 'Rename…' }).click();
  const renameDialog = page().getByRole('dialog', { name: 'Rename branch' });
  await renameDialog.getByRole('textbox', { name: 'Branch name' }).fill('Teal first');
  await renameDialog.getByRole('button', { name: 'Rename' }).click();
  await renameDialog.waitFor({ state: 'detached' });
  await eventually(async () => assert.equal(await card(rootId).locator('.variations-card-title').textContent(), 'Teal first'));
  // Hidden from its card: Branches puts it back.
  await card(coastalId).locator('[data-variations-more]').click();
  await page()
    .getByRole('menu')
    .getByRole('menuitem', { name: /Hide from the stage/ })
    .click();
  await eventually(async () => assert.equal(await stage().locator('.variations-card').count(), 2));
  assert.match((await stage().locator('[data-variations-branches]').textContent()) ?? '', /2 of 3 branches/);

  step('a branch promoted to the conversation its family started from, the other archived, and Undo taking it back');
  // Bold, open in the chat and on the canvas, has Coastal's colors now; the first conversation keeps its teal, and the
  // Shore section and image made on it, which Bold never kept.
  const unpromoted = heads();
  /** The History steps the site has now, an undone one past them left out: the next step replaces it. */
  const steps = async () => (await snapshot()).history.entries.filter((e) => e.applied).map((e) => e.label);
  const stepsBefore = (await steps()).length;
  await card(boldId).locator('[data-variations-more]').click();
  await page()
    .getByRole('menu')
    .getByRole('menuitem', { name: /Promote to “Teal first”/ })
    .click();
  const promoteDialog = page().getByRole('dialog', { name: 'Apply “Bold” to “Teal first”?' });
  // Coastal, hidden from the stage, is still one of the variations it offers to archive.
  await promoteDialog.getByRole('checkbox', { name: 'Archive the other variation: “Coastal”' }).check();
  await page().screenshot({ path: `${SHOTS}/design-variations-promote.png` });
  await promoteDialog.getByRole('button', { name: 'Apply design' }).click();
  // The comparison is over: the first conversation is open in the chat, with Bold's design on the canvas.
  await stage().waitFor({ state: 'detached' });
  await eventually(async () => assert.equal(await page().locator('.chat-title').textContent(), 'Teal first'));
  await eventually(async () => assert.equal(await canvasHas(CORAL), true));
  assert.equal(await canvasHas(TEAL), false);
  // The whole design: its pages and media library too, so the first conversation's own section and image are gone.
  assert.notEqual((await snapshot()).state.pages[home].rootIds[0], 'n_e2eshore');
  assert.equal((await snapshot()).state.assets.assets.a_e2eshore, undefined);
  assert.notEqual(heads()[rootId], unpromoted[rootId], 'the first conversation’s branch has Bold’s design');
  // Two History steps: opening the first conversation put its own design back, and Bold's was applied to it.
  assert.deepEqual((await steps()).slice(stepsBefore), ['Switch to “Teal first”', 'Apply “Bold” design']);
  assert.equal(heads()[boldId], unpromoted[boldId], 'Bold keeps its head');
  const organized = await page().evaluate(() => window.builder.ai.conversations());
  assert.deepEqual(organized.organization.archived, [coastalId]);
  await page().screenshot({ path: `${SHOTS}/design-variations-promoted.png` });
  // Undo, from the promotion's own notice, takes Bold's design back off the first conversation, which stays open with its
  // own, section and image included. Coastal stays archived: Undo is the design's.
  await page().locator('.toast', { hasText: '“Teal first” now has the design of “Bold”.' }).getByRole('button', { name: 'Undo' }).click();
  await eventually(async () => assert.equal(await canvasHas(TEAL), true));
  assert.equal(await canvasHas(CORAL), false);
  await eventually(async () => assert.equal((await snapshot()).state.pages[home].rootIds[0], 'n_e2eshore'));
  assert.equal((await snapshot()).state.assets.assets.a_e2eshore?.file, shore.file);
  // writeState updates the in-memory snapshot before finishSave publishes history.json.
  await eventually(async () => assert.equal(heads()[rootId], unpromoted[rootId]));
  assert.equal(await page().locator('.chat-title').textContent(), 'Teal first');
  assert.deepEqual((await page().evaluate(() => window.builder.ai.conversations())).organization.archived, [coastalId]);

  assert.deepEqual(session.pageErrors, [], 'no page errors');
  assert.equal((await ok('session.close')).ended, 'quit');
  passed = true;
  console.log('\ndesign-variations: all checks passed');
} finally {
  const closed = await session.close({ failed: !passed }).catch((e) => e);
  if (!passed && closed) console.log('session closed:', JSON.stringify(closed));
  if (passed) cleanup();
}
