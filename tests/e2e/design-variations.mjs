// Design Variations (#5175), as the issue verifies it: a conversation forked into branches with designs of their own,
// compared side by side as live pages from each branch's head (#5172) on the one preview server, over the centre
// between the sidebars with the chat open and usable beside them. The width, scroll and branch switches reach every
// artboard; a follow-up sent from a branch's artboard updates that artboard live; Escape goes back to the single canvas.
// A scripted model drives the app's real adapter and orchestrator.
import assert from 'node:assert/strict';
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
  await session.start({ fixture: 'business-v1' });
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
  await page().getByRole('button', { name: 'Earlier conversations' }).click();
  await page().locator('[role="menu"] [role^="menuitem"]').filter({ hasText: 'Coastal' }).first().click();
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
  // Pressed at the main process, as a real key press reaches its forwarder (injected page input never does).
  await session.app.evaluate(({ BrowserWindow }, url) => {
    const wc = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL() === url).webContents;
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  }, page().url());
  await eventually(async () =>
    assert.equal(await page().evaluate(() => document.activeElement?.classList.contains('variations-frame')), true)
  );
  assert.equal(await stage().count(), 1, 'still comparing');
  // A press of its own, apart from the first (whose copy reaching the editor too is no second press).
  await new Promise((r) => setTimeout(r, 700));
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

  assert.deepEqual(session.pageErrors, [], 'no page errors');
  assert.equal((await ok('session.close')).ended, 'quit');
  passed = true;
  console.log('\ndesign-variations: all checks passed');
} finally {
  const closed = await session.close({ failed: !passed }).catch((e) => e);
  if (!passed && closed) console.log('session closed:', JSON.stringify(closed));
  if (passed) cleanup();
}
