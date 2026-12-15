// Canvas screenshots for the AI chat (#4538), in the real app: Cmd/Ctrl+Shift+S opens the region selector over the
// window and Escape closes it with nothing taken; a region dragged over the page is captured without the selector,
// kept in the project's private chat folder (never Assets) and attached to the message as a chip that opens larger;
// the composer's camera button takes a second one, which is removed again; and the message sent shows the model the
// picture beside its words, with the page, width, breakpoint and region in its context. The selector's Record choice
// (#4539) records a region while the page scrolls under it; the Pick frames sheet picks frames of it evenly, which are
// attached and sent as pictures that say when each was taken. The model is a local
// OpenAI-compatible server in this process that says it takes pictures, so nothing is sent to a real provider.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { chooseMenu, createProject, eventually, launch, menuTree, scratch, step } from './harness.mjs';
import { MockOpenAIServer, envelopeReply } from '../unit/mock-openai-server.ts';

const { WORK, SHOTS, cleanup } = scratch('ai-screenshots');
const server = await new MockOpenAIServer().start();
// A llama-server whose one model takes pictures.
server.routes['/props'] = { body: { modalities: { vision: true }, default_generation_settings: { n_ctx: 32768 } } };
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
let app;
let passed = false;

try {
  const launched = await launch(WORK);
  app = launched.app;
  const { win, errors } = launched;
  await win.evaluate(
    (baseURL) =>
      window.builder.app.setSettings({
        ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'constrained-json' } }
      }),
    server.baseURL
  );
  await win.reload();
  await win.waitForSelector('.welcome');

  const message = () => win.getByRole('textbox', { name: 'Message' });
  const selector = () => win.getByTestId('region-capture');
  const chips = () => win.locator('.composer .screenshot-chip');
  const posts = () => server.requests.filter((r) => r.method === 'POST');
  const strings = (v) =>
    typeof v === 'string'
      ? [v]
      : Array.isArray(v)
        ? v.flatMap(strings)
        : v && typeof v === 'object'
          ? Object.values(v).flatMap(strings)
          : [];
  /** Drag out `region` (a part of the window), or 15% to 55% of the area the selector outlines. */
  const dragOverPage = async (region) => {
    const box = await win.locator('.region-capture-area').boundingBox();
    assert.ok(box && box.width > 100 && box.height > 100, 'the selector outlines the page');
    const r = region ?? { x: box.x + box.width * 0.15, y: box.y + box.height * 0.15, width: box.width * 0.4, height: box.height * 0.4 };
    await win.mouse.move(r.x, r.y);
    await win.mouse.down();
    await win.mouse.move(r.x + r.width, r.y + r.height, { steps: 6 });
    await win.locator('.region-capture-rect').waitFor();
    await win.mouse.up();
    // What is taken: the part of it over the page.
    const x = Math.max(r.x, box.x);
    const y = Math.max(r.y, box.y);
    return { x, y, width: Math.min(r.x + r.width, box.x + box.width) - x, height: Math.min(r.y + r.height, box.y + box.height) - y };
  };
  /** The share of the picture covered by the editor's blue marks. On Windows, subpixel text smoothing puts
   *  one or two blue pixels along letters even in the clean reference. Look for continuous strokes there. */
  const editorBlue = async (picture) => {
    const { data, info } = await sharp(picture).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const stroke = process.platform === 'win32' ? 3 : 1;
    let n = 0;
    for (let y = 0; y < info.height; y++) {
      let run = 0;
      for (let x = 0; x < info.width; x++) {
        const i = (y * info.width + x) * 3;
        run = data[i + 2] > data[i] + 60 && data[i + 2] > data[i + 1] + 25 ? run + 1 : 0;
        if (run === stroke) n += stroke;
        else if (run > stroke) n++;
      }
    }
    return n / (info.width * info.height);
  };
  /** How far apart two pictures of a region are, drawn small and grey: 0 is the same. */
  const apart = async (a, b) => {
    const small = (p) => sharp(p).removeAlpha().greyscale().resize({ width: 96, height: 48, fit: 'fill' }).raw().toBuffer();
    const [x, y] = await Promise.all([small(a), small(b)]);
    let sum = 0;
    for (let i = 0; i < x.length; i++) sum += Math.abs(x[i] - y[i]);
    return sum / x.length;
  };
  const overlap = (a, b) => {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    return { x, y, width: Math.min(a.x + a.width, b.x + b.width) - x, height: Math.min(a.y + a.height, b.y + b.height) - y };
  };

  step('a business site with its home page on the canvas');
  const frame = await createProject(win, { name: 'Shot Studio', parentDir: WORK, starter: 'business', sampleImages: false });
  const projectDir = join(
    WORK,
    readdirSync(WORK).find((d) => existsSync(join(WORK, d, '.siteorigin')))
  );
  const folder = join(projectDir, '.siteorigin', 'sessions', 'chat', 'screenshots');
  const assetsBefore = Object.keys((await win.evaluate(() => window.builder.project.snapshot())).state.assets.assets).length;
  if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
    await win.locator('.rail-right [data-rail="ai"]').click();
  await message().waitFor();

  step('the shortcut opens the selector, and Escape closes it with nothing taken');
  await win.keyboard.press(`${MOD}+Shift+S`);
  await selector().waitFor();
  await win.locator('.region-capture-hint').getByText('Drag over the page').waitFor();
  await win.keyboard.press('Escape');
  await selector().waitFor({ state: 'detached' });
  assert.equal(await chips().count(), 0, 'nothing attached');
  assert.equal(existsSync(folder), false, 'nothing kept');

  step('the application menu closes it too: Settings opens with the selector gone');
  await win.keyboard.press(`${MOD}+Shift+S`);
  await selector().waitFor();
  const settingsAt = (nodes) => {
    for (const n of nodes ?? []) {
      if (n.label === 'Settings…') return n.path;
      const found = settingsAt(n.items);
      if (found) return found;
    }
    return null;
  };
  const settingsPath = settingsAt(await menuTree(app));
  assert.ok(settingsPath, 'a Settings… item in the application menu');
  await chooseMenu(app, settingsPath);
  await selector().waitFor({ state: 'detached' });
  const settings = win.getByRole('dialog', { name: /settings/i });
  await settings.waitFor();
  await win.keyboard.press('Escape');
  await settings.waitFor({ state: 'detached' });
  assert.equal(await chips().count(), 0, 'nothing attached');

  step('with the hero heading selected, the shortcut pressed in the page opens the selector over it');
  await frame.locator('h1').first().click();
  await win.locator('.ov-selected').first().waitFor();
  const h1 = await frame.locator('h1').first().boundingBox();
  // The heading, with room around it for the marks the canvas draws on it.
  const around = { x: h1.x - 24, y: h1.y - 36, width: Math.min(h1.width, 480) + 48, height: h1.height + 72 };
  // The region as the window shows it now, the selected hero's box and the heading's outline and tag drawn over it.
  const shown = overlap(
    overlap(around, await win.locator('.frame-box iframe').boundingBox()),
    await win.locator('.canvas-scroll').boundingBox()
  );
  const marked = await win.screenshot({ clip: shown, path: join(SHOTS, 'ai-screenshots-marked.png') });
  assert.ok((await editorBlue(marked)) > 0.002, 'the canvas marks the selection there');
  await win.keyboard.press(`${MOD}+Shift+S`);
  await selector().waitFor();
  await win.screenshot({ path: join(SHOTS, 'ai-screenshots-selector.png') });
  const dragged = await dragOverPage(around);
  await selector().waitFor({ state: 'detached', timeout: 15000 });
  await eventually(async () => assert.equal(await chips().count(), 1));
  await eventually(async () =>
    assert.equal(await message().evaluate((el) => el === document.activeElement), true, 'the message box has the keyboard')
  );
  const id = await chips().first().getAttribute('data-screenshot-id');
  assert.match(id, /^s_[a-z0-9]{8}$/);
  const file = join(folder, `${id}.png`);
  assert.ok(existsSync(file), 'the picture is in .siteorigin/sessions/chat/screenshots');
  const meta = await sharp(file).metadata();
  // The region at the window's device pixels (1x or 2x), never the whole window.
  const scale = meta.width / dragged.width;
  assert.ok(scale > 0.9 && scale < 2.2, `captured at the region's size (${meta.width} for ${Math.round(dragged.width)} px)`);
  assert.ok(
    Math.abs(meta.height / dragged.height - scale) < 0.1,
    `and its proportions (${meta.width} × ${meta.height} for ${Math.round(dragged.width)} × ${Math.round(dragged.height)})`
  );
  // The page as it shows with nothing selected and nothing over it: the capture has neither the selector nor the
  // canvas's marks on the heading, and is of that very region.
  // Escape from the editor itself (not the message box) clears the selection.
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await win.keyboard.press('Escape');
  await win.mouse.move(4, 4);
  await win.locator('.ov-selected').waitFor({ state: 'detached' });
  await win.waitForTimeout(300);
  const clean = await win.screenshot({ clip: dragged, path: join(SHOTS, 'ai-screenshots-reference.png') });
  copyFileSync(file, join(SHOTS, 'ai-screenshots-captured.png'));
  const blue = await editorBlue(file);
  const fromClean = await apart(file, clean);
  const fromMarked = await apart(file, marked);
  console.log(
    `  editor blue: ${(blue * 100).toFixed(3)}%; from the clean page: ${fromClean.toFixed(2)}, from the marked one: ${fromMarked.toFixed(2)}`
  );
  assert.ok((await editorBlue(clean)) < 0.0005, 'the clean page itself has no marks');
  assert.ok(fromClean < fromMarked, 'the capture matches the clean page more closely than the selection');
  assert.ok(blue < 0.0005, 'none of the canvas marks are in it');
  assert.ok(fromClean < 1.5, 'it is the region dragged out, as the page shows it');
  const snap = await win.evaluate(() => window.builder.project.snapshot());
  assert.equal(Object.keys(snap.state.assets.assets).length, assetsBefore, 'nothing was added to Assets');
  await eventually(async () =>
    assert.equal(
      await chips()
        .first()
        .locator('img')
        .evaluate((img) => img.complete && img.naturalWidth > 0),
      true,
      'the chip shows it'
    )
  );
  assert.match(await chips().first().innerText(), /Screenshot 1/);
  assert.match(await chips().first().innerText(), /Home, Desktop/);

  step('the chip opens the screenshot larger');
  await chips().first().getByRole('button', { name: 'See Screenshot 1 larger' }).click();
  const dialog = win.getByRole('dialog', { name: 'Screenshot 1' });
  await dialog.waitFor();
  await eventually(async () => assert.equal(await dialog.locator('img').evaluate((img) => img.complete && img.naturalWidth > 0), true));
  await dialog.screenshot({ path: join(SHOTS, 'ai-screenshots-preview.png') });
  await win.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  step('the camera button takes another, which can be removed');
  await win.getByRole('button', { name: 'Capture a screenshot of the canvas' }).click();
  await selector().waitFor();
  await dragOverPage();
  await eventually(async () => assert.equal(await chips().count(), 2));
  await win.locator('.composer').screenshot({ path: join(SHOTS, 'ai-screenshots-composer.png') });
  const second = await chips().nth(1).getAttribute('data-screenshot-id');
  assert.notEqual(second, id, 'a screenshot of its own');
  await win.getByRole('button', { name: 'Remove Screenshot 2 from the message' }).click();
  await eventually(async () => assert.equal(await chips().count(), 1));
  assert.equal(await chips().first().getAttribute('data-screenshot-id'), id, 'the first one stays');

  step('sent, the model sees the picture with the page, width and region it was taken of');
  const before = posts().length;
  server.script(envelopeReply('finish', { message: 'That heading is set tight.' }));
  await message().fill('Why does this look cramped?');
  await message().press('Enter');
  await win.locator('.chat-log').getByText('That heading is set tight.').waitFor({ timeout: 30000 });
  const sent = posts()[before];
  const pictures = strings(sent.body.messages).filter((s) => s.startsWith('data:image/png;base64,'));
  assert.equal(pictures.length, 1, 'one picture beside the request');
  const said = strings(sent.body.messages).find((t) => t.includes('<editor_context>'));
  const context = JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(said)[1]);
  assert.equal(context.screenshots.length, 1);
  assert.match(
    context.screenshots[0],
    /^Screenshot 1: page "Home" \(.+\) at \d+ px wide \(the desktop breakpoint\), the region \d+ × \d+ px at x \d+, y \d+ of the page, shown as image 1/
  );
  await win.locator('.chat-log .msg-user .screenshot-chip').waitFor();
  assert.equal(await chips().count(), 0, 'the sent screenshot left the composer');
  assert.deepEqual(readdirSync(folder).filter((f) => f.endsWith('.png')).length, 2, 'both pictures stay until the next opening tidies up');
  await win.locator('.chat').screenshot({ path: join(SHOTS, 'ai-screenshots-sent.png') });

  step('Record mode records the region while the page scrolls, and the frames picked are attached and sent');
  await win.getByRole('button', { name: 'Capture a screenshot of the canvas' }).click();
  await selector().waitFor();
  await win.getByRole('radio', { name: 'Record' }).click();
  await win.locator('.region-capture-hint').getByText('Drag over the part of the page to record').waitFor();
  // The page shows in Preview, where it can be worked, once the canvas has taken the room it gives.
  await win.waitForTimeout(800);
  const recorded = await dragOverPage();
  await selector().waitFor({ state: 'detached', timeout: 15000 });
  const bar = win.getByTestId('recording-bar');
  await bar.waitFor();
  const barBox = await bar.boundingBox();
  const clear = overlap(barBox, recorded);
  assert.ok(clear.width <= 0 || clear.height <= 0, 'the recording bar stands clear of the region it records');
  await win.mouse.move(recorded.x + recorded.width / 2, recorded.y + recorded.height / 2);
  for (let i = 0; i < 6; i++) {
    await win.mouse.wheel(0, 160);
    await win.waitForTimeout(150);
  }
  await bar.getByRole('button', { name: 'Stop' }).click();
  const sheet = win.getByRole('dialog', { name: 'Pick frames' });
  await sheet.waitFor();
  const taken = await sheet.getByRole('option').count();
  assert.ok(taken >= 5, `frames were taken while it recorded (${taken})`);
  await eventually(async () =>
    assert.equal(await sheet.locator('.frame-stage img').evaluate((img) => img.complete && img.naturalWidth > 0), true)
  );
  await sheet.screenshot({ path: join(SHOTS, 'ai-screenshots-pick-frames.png') });
  await sheet.getByRole('button', { name: 'Pick evenly' }).click();
  await win.getByRole('menuitem', { name: 'Every 2nd frame' }).click();
  // Every 2nd frame is half of them, the first among them; the message has room for four.
  const picked = Math.min(4, Math.ceil(taken / 2));
  assert.match(await sheet.getByRole('status').innerText(), new RegExp(`^${picked} of 4 selected`));
  const jpegsBefore = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.jpg')).length : 0;
  await sheet.getByRole('button', { name: `Attach ${picked} frames` }).click();
  await sheet.waitFor({ state: 'detached', timeout: 15000 });
  await eventually(async () => assert.equal(await chips().count(), picked));
  assert.match(await chips().first().innerText(), /frame 1 of \d+ at 0\.0 s/);
  const frameFiles = readdirSync(folder).filter((f) => f.endsWith('.jpg'));
  assert.equal(frameFiles.length - jpegsBefore, picked, 'only the frames picked are kept');
  const firstFrame = join(folder, `${await chips().first().getAttribute('data-screenshot-id')}.jpg`);
  const lastFrame = join(
    folder,
    `${await chips()
      .nth(picked - 1)
      .getAttribute('data-screenshot-id')}.jpg`
  );
  const moved = await apart(firstFrame, lastFrame);
  console.log(`  first to last frame: ${moved.toFixed(2)}`);
  assert.ok(moved > 2, 'the frames show the page as it scrolled');
  assert.equal((await editorBlue(firstFrame)) < 0.0005, true, 'none of the canvas marks are in a frame');
  const beforeFrames = posts().length;
  server.script(envelopeReply('finish', { message: 'The header jumps as it sticks.' }));
  await message().fill('What moves as the page scrolls?');
  await message().press('Enter');
  await win.locator('.chat-log').getByText('The header jumps as it sticks.').waitFor({ timeout: 30000 });
  const sentFrames = posts()[beforeFrames];
  assert.equal(
    strings(sentFrames.body.messages).filter((t) => t.startsWith('data:image/jpeg;base64,')).length,
    picked,
    'a picture of each frame beside the request'
  );
  const saidFrames = strings(sentFrames.body.messages).find((t) => t.includes('<editor_context>'));
  const framesContext = JSON.parse(/<editor_context>\n([\s\S]*)\n<\/editor_context>/.exec(saidFrames)[1]);
  assert.equal(framesContext.screenshots.length, picked);
  assert.match(framesContext.screenshots[0], /frame 1 of \d+ of the [\d.]+ s recording "r_[a-z0-9]{8}" of that region, taken 0\.0 s in/);

  assert.deepEqual(errors, [], 'no page errors');
  passed = true;
  console.log('\nai-screenshots: all checks passed');
} finally {
  await app?.close().catch(() => undefined);
  await server.stop().catch(() => undefined);
  if (passed) cleanup();
}
