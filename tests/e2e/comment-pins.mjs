// Comment pin mode (#4547), in the real app: the toolbar's Comment pins button turns the mode on, with its bar at the
// canvas's foot; a click on the page drops pin 1 on the element there, takes a crop of it into the project's private
// chat folder (never Assets) and opens its editor, where `@` offers mentions and Escape closes them first; a click
// outside keeps what was written, and Escape on a new pin takes it away again; the pins come back after a restart;
// Send hands the pins to the AI as one message, its crop shown to the model beside the pin's facts, and the pin stays
// on the page with its request's live status (#4548): working while it runs, then how it ended, with a read-only card
// that shows its turn in the chat and reopens it as a draft. The model is a local OpenAI-compatible server in this process, so nothing is sent to a real provider.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { clickPreview, createProject, eventually, launch, scratch, step } from './harness.mjs';
import { MockOpenAIServer, envelopeReply } from '../unit/mock-openai-server.ts';

const { WORK, SHOTS, cleanup } = scratch('comment-pins');
const server = await new MockOpenAIServer().start();
// A llama-server whose one model takes pictures.
server.routes['/props'] = { body: { modalities: { vision: true }, default_generation_settings: { n_ctx: 32768 } } };
let app;
let passed = false;
const allErrors = [];

try {
  let launched = await launch(WORK);
  app = launched.app;
  let { win, errors } = launched;
  await win.evaluate(
    (baseURL) =>
      window.builder.app.setSettings({
        ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'constrained-json' } }
      }),
    server.baseURL
  );
  await win.reload();
  await win.waitForSelector('.welcome');

  const toggle = () => win.getByRole('button', { name: /^Comment pins(, \d+ pins? on this page)?$/ });
  const bar = () => win.getByRole('toolbar', { name: 'Comment pins' });
  const markers = () => win.locator('.comment-pin');
  const editor = () => win.locator('.comment-pin-editor');
  const comment = (n) => win.getByRole('textbox', { name: `Comment for pin ${n}` });
  const posts = () => server.requests.filter((r) => r.method === 'POST');
  /** Once the page's frame has kept its place for a quarter of a second: the bar at the foot makes room for itself. */
  const settled = () =>
    win.evaluate(
      () =>
        new Promise((resolve) => {
          let last = '';
          let still = 0;
          const tick = () => {
            const b = document.querySelector('.frame-box iframe')?.getBoundingClientRect();
            const now = b ? `${b.x},${b.y},${b.width},${b.height}` : '';
            still = now === last ? still + 1 : 0;
            last = now;
            if (still >= 15) resolve(undefined);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        })
    );
  const strings = (v) =>
    typeof v === 'string'
      ? [v]
      : Array.isArray(v)
        ? v.flatMap(strings)
        : v && typeof v === 'object'
          ? Object.values(v).flatMap(strings)
          : [];

  step('a business site with its home page on the canvas');
  let frame = await createProject(win, { name: 'Pin Studio', parentDir: WORK, starter: 'business', sampleImages: false });
  const projectDir = join(
    WORK,
    readdirSync(WORK).find((d) => existsSync(join(WORK, d, '.siteorigin')))
  );
  const folder = join(projectDir, '.siteorigin', 'sessions', 'chat', 'screenshots');
  const workspace = () => {
    const f = join(projectDir, '.siteorigin', 'workspace.json');
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
  };
  const assetsBefore = Object.keys((await win.evaluate(() => window.builder.project.snapshot())).state.assets.assets).length;

  step('the toolbar button turns the mode on, with its bar at the canvas’s foot');
  assert.equal(await toggle().getAttribute('aria-label'), 'Comment pins');
  assert.equal(await toggle().getAttribute('aria-pressed'), 'false');
  await toggle().click();
  assert.equal(await toggle().getAttribute('aria-pressed'), 'true');
  await bar().getByText('Click the page to pin a comment').waitFor();
  await settled();

  step('a click on the hero heading drops pin 1 there, takes its crop and opens its editor');
  await clickPreview(win, frame.locator('h1').first());
  await eventually(async () => assert.equal(await markers().count(), 1));
  assert.equal(await toggle().getAttribute('aria-label'), 'Comment pins, 1 pin on this page');
  assert.equal((await markers().first().textContent()).trim(), '1');
  await editor().waitFor();
  assert.match(await editor().locator('.comment-pin-title').textContent(), /^Pin 1 on /);
  await eventually(async () =>
    assert.equal(await comment(1).evaluate((el) => el === document.activeElement), true, 'the comment has the keyboard')
  );
  const crop = editor().locator('.screenshot-chip');
  await crop.waitFor({ timeout: 15000 });
  const cropId = await crop.getAttribute('data-screenshot-id');
  assert.match(cropId, /^s_[a-z0-9]{8}$/);
  const cropFile = join(folder, `${cropId}.png`);
  assert.ok(existsSync(cropFile), 'the crop is in .siteorigin/sessions/chat/screenshots');
  const meta = await sharp(cropFile).metadata();
  const heading = await frame
    .locator('h1')
    .first()
    .evaluate((el) => {
      const { left, right } = el.getBoundingClientRect();
      return { left, right, viewportWidth: innerWidth };
    });
  const preview = await win.locator('.frame-box iframe').boundingBox();
  const view = await win.locator('.canvas-scroll').boundingBox();
  const cropZoom = preview.width / heading.viewportWidth;
  const left = preview.x + heading.left * cropZoom;
  const right = preview.x + heading.right * cropZoom;
  const visibleWidth = Math.min(right, view.x + view.width) - Math.max(left, view.x);
  assert.ok(
    visibleWidth > 0 && meta.width >= visibleWidth * 0.9,
    `the crop takes in the visible heading (${meta.width} for ${Math.round(visibleWidth)} px)`
  );
  const snap = await win.evaluate(() => window.builder.project.snapshot());
  assert.equal(Object.keys(snap.state.assets.assets).length, assetsBefore, 'nothing was added to Assets');
  await win.screenshot({ path: join(SHOTS, 'comment-pins-editor.png') });
  // An empty pin only closes: its Cancel is a plain button, and Done, once there is something to keep, the primary (#5245).
  const close = () => editor().locator('.comment-pin-foot .btn').last();
  assert.equal((await close().textContent()).trim(), 'Cancel');
  assert.equal(await close().evaluate((el) => el.classList.contains('btn-primary')), false, 'Cancel is not the primary');
  await editor().getByText('Include in Send to AI').waitFor();

  step('@ offers mentions, and Escape closes them before the editor');
  await comment(1).pressSequentially('Make @');
  await editor().locator('.mention-menu').waitFor();
  await win.keyboard.press('Escape');
  await editor().locator('.mention-menu').waitFor({ state: 'detached' });
  assert.equal(await editor().count(), 1, 'the editor stays open');
  await comment(1).fill('Make the heading shorter');
  assert.equal((await close().textContent()).trim(), 'Done');
  assert.equal(await close().evaluate((el) => el.classList.contains('btn-primary')), true, 'Done is the primary');

  step('a click outside keeps what was written');
  const scroll = await win.locator('.canvas-scroll').boundingBox();
  await win.mouse.click(scroll.x + 6, scroll.y + scroll.height - 6);
  await editor().waitFor({ state: 'detached' });
  assert.equal(await markers().count(), 1);
  assert.match(await markers().first().getAttribute('aria-label'), /Make the heading shorter/);
  await bar().getByText('1 pin').waitFor();
  await bar().getByRole('button', { name: 'Send 1 to AI' }).waitFor();

  step('Escape on a new pin takes it away again');
  await clickPreview(win, frame.getByText(/designs homes and small workplaces/).first());
  await eventually(async () => assert.equal(await markers().count(), 2));
  await editor().waitFor();
  await editor().locator('.screenshot-chip').waitFor({ timeout: 15000 });
  await bar().getByText('2 pins').waitFor();
  await comment(2).fill('Not this one');
  await win.keyboard.press('Escape');
  await editor().waitFor({ state: 'detached' });
  await eventually(async () => assert.equal(await markers().count(), 1));
  await bar().getByText('1 pin').waitFor();

  step('Escape on a kept pin puts back what was kept');
  await markers().first().click();
  await editor().waitFor();
  await comment(1).fill('Something else');
  await win.keyboard.press('Escape');
  await editor().waitFor({ state: 'detached' });
  assert.match(await markers().first().getAttribute('aria-label'), /Make the heading shorter/);

  step('dragged onto the lead paragraph, the pin moves there with its words, and its crop is taken again');
  const from = await markers().first().boundingBox();
  const to = await (
    await frame
      .getByText(/designs homes and small workplaces/)
      .first()
      .elementHandle()
  ).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 3, y: r.y + r.height / 2 };
  });
  const iframe = await win.locator('.frame-box iframe').boundingBox();
  const zoom = iframe.width / (await win.locator('.frame-box iframe').evaluate((el) => el.offsetWidth));
  const target = { x: iframe.x + to.x * zoom, y: iframe.y + to.y * zoom };
  await win.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await win.mouse.down();
  await win.mouse.move(target.x, target.y, { steps: 8 });
  assert.equal(await win.locator('.comment-pin.dragging').count(), 1, 'the marker follows the pointer');
  await win.mouse.up();
  await eventually(async () => assert.doesNotMatch(await markers().first().getAttribute('aria-label'), /^Pin 1 on Heading/));
  assert.match(await markers().first().getAttribute('aria-label'), /^Pin 1 on .*Make the heading shorter/);
  assert.equal(await editor().count(), 0, 'a drag opens nothing');
  const marker = await markers().first().boundingBox();
  assert.ok(Math.hypot(marker.x - target.x, marker.y + marker.height - target.y) < 40, 'the marker is where it was let go');
  let movedCrop = null;
  let movedTarget = null;
  await eventually(() => {
    const pins = workspace().commentPins?.pins ?? [];
    assert.equal(pins.length, 1);
    assert.equal(pins[0].target.partId, 'lead', 'anchored to the lead paragraph');
    movedTarget = pins[0].target;
    movedCrop = pins[0].saved.crop?.id;
    assert.match(movedCrop ?? '', /^s_[a-z0-9]{8}$/);
    assert.notEqual(movedCrop, cropId, 'a new crop');
  }, 15000);

  step('the pins are kept with the project and come back after a restart');
  await eventually(() => {
    const pins = workspace().commentPins?.pins ?? [];
    assert.equal(pins.length, 1);
    assert.equal(pins[0].saved.text, 'Make the heading shorter');
    assert.equal(pins[0].saved.crop.id, movedCrop);
  });
  await app.close();
  allErrors.push(...errors);
  launched = await launch(WORK);
  ({ app, win, errors } = launched);
  const opened = await win.evaluate((d) => window.builder.projects.open(d), projectDir);
  assert.equal(opened.ok, true, `the project opens: ${opened.message ?? ''}`);
  await win.waitForSelector('.editor');
  frame = win.frameLocator('.frame-box iframe');
  await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 90000 });
  await toggle().click();
  await settled();
  await eventually(async () => assert.equal(await markers().count(), 1), 20000);
  assert.match(await markers().first().getAttribute('aria-label'), /Make the heading shorter/);
  assert.ok(existsSync(join(folder, `${movedCrop}.png`)), 'the opening’s tidy-up kept the pin’s crop');

  step('Send hands the pins to the AI as one message, with the crop beside the pin’s facts');
  const before = posts().length;
  // An edit answered with no change is checked again: every answer says the same. The first is held, so the pin is
  // seen working.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  server.script(
    { ...envelopeReply('finish', { message: 'Shortened it.' }), hold: held },
    ...Array.from({ length: 3 }, () => envelopeReply('finish', { message: 'Shortened it.' }))
  );
  await bar()
    .getByRole('button', { name: /Send 1/ })
    .click();
  await eventually(() => assert.ok(posts().length > before, 'the request reached the model'), 30000);
  const sent = posts()[before];
  const words = strings(sent.body.messages);
  assert.ok(
    words.some((t) => t.includes('Pin 1 (') && t.includes('Make the heading shorter')),
    'the message names the pin and its words'
  );
  assert.equal(words.filter((s) => s.startsWith('data:image/png;base64,')).length, 1, 'the crop beside the request');
  const said = words.map((t) => /<editor_context>\n([\s\S]*?)\n<\/editor_context>/.exec(t)).findLast(Boolean);
  assert.ok(said, 'the request carries the editor context');
  const context = JSON.parse(said[1]);
  assert.equal(context.pins.length, 1);
  assert.match(
    context.pins[0],
    /^Pin 1 is on "[^"]+" \(node "[^"]+" of page "[^"]+"(, inside placement [^)]+)?, part "lead"\), dropped at \d+ px wide \(the desktop breakpoint\), .* Its crop is shown as image 1\.$/
  );
  assert.ok(context.pins[0].includes(`node "${movedTarget.nodeId}"`), 'the facts name the element the pin was moved to');
  await win.locator('.chat-log .msg-user .screenshot-chip').waitFor();

  step('the sent pin stays on the page, working while its request runs');
  await eventually(async () => assert.equal(await markers().first().getAttribute('data-pin-status'), 'working'), 20000);
  assert.equal(await markers().count(), 1);
  await bar().getByText('1 working').waitFor();
  await eventually(() => {
    const pins = workspace().commentPins?.pins ?? [];
    assert.equal(pins.length, 1, 'kept with the project');
    assert.equal(pins[0].sent?.status, 'working');
    assert.match(pins[0].sent?.runId ?? '', /\S/);
  });
  await markers().first().click();
  const card = () => win.locator('.comment-pin-sent');
  await card().getByText('Working', { exact: true }).waitFor();
  assert.equal(await comment(1).count(), 0, 'read-only: no comment box');
  await win.screenshot({ path: join(SHOTS, 'comment-pins-working.png') });
  release();

  step('then shows how its request ended, until it is reopened');
  // The mock answers with no change, so the request ends unfinished: the pin stays, needing the author.
  await eventually(async () => assert.equal(await markers().first().getAttribute('data-pin-status'), 'unfinished'), 60000);
  await card().getByText('Unfinished', { exact: true }).waitFor();
  await bar().getByText('1 needs you').waitFor();
  await eventually(() => assert.equal(workspace().commentPins?.pins?.[0]?.sent?.status, 'unfinished'));
  await win.screenshot({ path: join(SHOTS, 'comment-pins-sent.png') });
  // Out of the mode, a pin that needs the author stays on the canvas with its status.
  await bar().getByRole('button', { name: 'Exit' }).click();
  await bar().waitFor({ state: 'detached' });
  await eventually(async () => assert.equal(await markers().first().getAttribute('data-pin-status'), 'unfinished'));
  await toggle().click();
  await bar().getByText('1 needs you').waitFor();
  if (!(await card().isVisible())) await markers().first().click();
  await card().getByRole('button', { name: 'Show in chat' }).click();
  await card().waitFor({ state: 'detached' });
  await eventually(async () => {
    const asked = win.locator('.chat-log .msg-user').last();
    const box = await asked.boundingBox();
    const log = await win.locator('.chat-log').boundingBox();
    assert.ok(box && log && box.y >= log.y - 2 && box.y < log.y + log.height, 'the pins’ message is in view');
  });
  if (!(await card().isVisible())) await markers().first().click();
  await card().getByRole('button', { name: 'Reopen' }).click();
  await comment(1).waitFor();
  assert.equal(await comment(1).inputValue(), 'Make the heading shorter', 'reopened with its words');
  assert.equal(await markers().first().getAttribute('data-pin-status'), null);
  await win.keyboard.press('Escape');
  await editor().waitFor({ state: 'detached' });
  await eventually(() => {
    const pins = workspace().commentPins?.pins ?? [];
    assert.equal(pins.length, 1);
    assert.equal(pins[0].sent, undefined, 'a draft again');
    assert.equal(pins[0].saved.text, 'Make the heading shorter');
  });
  await bar()
    .getByRole('button', { name: /Send 1/ })
    .waitFor();

  step('Save as note keeps the pin in Notes & tasks, on its element, and takes it off the page (#5313)');
  await markers().first().click();
  await editor().waitFor();
  await editor().getByRole('button', { name: 'Save as note' }).click();
  await editor().waitFor({ state: 'detached' });
  await eventually(async () => assert.equal(await markers().count(), 0, 'the pin left the page'));
  await eventually(async () => assert.deepEqual(workspace().commentPins?.pins ?? [], [], 'and its project'));
  await win.getByRole('button', { name: 'Show notes' }).click();
  const noteRow = win.locator('.notes-row:has-text("Make the heading shorter")');
  await noteRow.waitFor();
  assert.match(await noteRow.locator('.notes-jump').textContent(), / on Home/);
  assert.equal(await win.locator('.notes-btn').getAttribute('aria-label'), 'Notes & tasks, 1 note open', 'Notes & tasks counts it');
  await win.screenshot({ path: join(SHOTS, 'comment-pins-note.png') });
  await win.keyboard.press('Escape');

  step('Exit leaves the mode');
  await bar().getByRole('button', { name: 'Exit' }).click();
  await bar().waitFor({ state: 'detached' });
  assert.equal(await toggle().getAttribute('aria-pressed'), 'false');

  allErrors.push(...errors);
  assert.deepEqual(allErrors, [], 'no page errors');
  passed = true;
  console.log('\ncomment-pins: all checks passed');
} finally {
  await app?.close().catch(() => undefined);
  await server.stop().catch(() => undefined);
  if (passed) cleanup();
}
