// Design capture for replacing a shared recording or video in Assets (#6872): the Audio and Videos tabs with one file
// played in two places, one played once and one nothing plays, each open, with another file chosen to play instead,
// and the result of switching. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/asset-media-replace.mjs
//
// The files go through the app's own import seam (project.importAssets with file paths) and the players through
// project.apply, so names, details, uses and places are the real ones. Recordings are tones written here with their own
// lengths; videos are made with ffmpeg when it is installed (each its own picture and length), else copies of one clip.
// Each capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `media-{state}--{theme}.png`.
import { copyFileSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('asset media replace capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'asset-media-replace');
mkdirSync(OUT, { recursive: true });
const THEMES = ['light', 'dark'];

const { WORK, cleanup } = scratch('design-media-replace');
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 1000 } });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await createProject(win, { name: 'Canal House Gallery', parentDir: join(WORK, 'sites'), starter: 'business' });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const panel = win.locator('aside.side-panel');

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}
/**
 * Capture a state; `check` must be visible at the moment of capture. `keep` leaves the pointer and focus where they
 * are; `window` captures the whole window (the panel and the notice a change leaves), else the sidebar alone.
 */
async function shot(state, check, { themes = THEMES, keep = false, window = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    // Parked on the status bar, in the editor itself: over the preview iframe the editor keeps a stale :hover.
    if (!keep) await win.mouse.move(900, 994);
    await pause(300);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) {
      await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write (see debug-${state}--${theme}.png)`);
    }
    const path = join(OUT, `media-${state}--${theme}.png`);
    if (window) await win.screenshot({ path });
    else await panel.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}
const apply = async (operations, label) => {
  const r = await win.evaluate(([operations, label]) => window.builder.project.apply({ operations }, { label }), [operations, label]);
  if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
  return r;
};
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());

// ---- Fixtures ----
const FIX = join(WORK, 'fixtures');
mkdirSync(FIX, { recursive: true });
/** A mono 16-bit WAV of a tone `seconds` long: each recording its own length, so its facts tell it apart. */
const wav = (name, seconds, hz) => {
  const rate = 8000;
  const samples = Math.round(seconds * rate);
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + samples * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 6000), 44 + i * 2);
  const p = join(FIX, name);
  writeFileSync(p, buf);
  return p;
};
let ffmpeg = true;
try {
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  ffmpeg = false;
}
/** A short MP4 with its own picture and length, or (without ffmpeg) a copy of the repository's one clip. */
const clip = (name, seconds, source) => {
  const p = join(FIX, ffmpeg ? `${name}.mp4` : `${name}.webm`);
  if (!ffmpeg) copyFileSync('tests/fixtures/green.webm', p);
  else
    execFileSync(
      'ffmpeg',
      [
        ...['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `${source}=size=640x360:rate=24:duration=${seconds}`],
        ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-movflags', '+faststart', p]
      ],
      { stdio: 'inherit' }
    );
  return p;
};
const audioPaths = [
  wav('A conversation with Nadina Hills at Canal House.wav', 8, 330),
  wav('Canal House interview (broadcast edit).wav', 21, 392),
  wav('Canal House interview (social excerpt).wav', 11, 440),
  wav('Opening night welcome.wav', 5, 523)
];
const videoPaths = [
  clip('Kiln tour full walk-through', 12, 'testsrc2'),
  clip('Kiln tour short cut', 6, 'smptebars'),
  clip('Glazing demo', 4, 'rgbtestsrc')
];
const importKind = async (paths, kind) => {
  const r = await win.evaluate(([p, k]) => window.builder.project.importAssets(p, k), [paths, kind]);
  if (!r.ok || r.assetIds.length !== paths.length) throw new Error(`the ${kind} files did not import: ${r.message ?? JSON.stringify(r)}`);
  return r.assetIds;
};
const audioIds = await importKind(audioPaths, 'audio');
const videoIds = await importKind(videoPaths, 'video');
const snapA = await snapshot();
const assets = snapA.state.assets.assets;
const byOrigin = (ids, part) => {
  const id = ids.find((i) => (assets[i].originalName ?? assets[i].file ?? '').includes(part));
  if (!id) throw new Error(`no imported file from "${part}"`);
  return id;
};
const firstCut = byOrigin(audioIds, 'Nadina Hills');
const broadcast = byOrigin(audioIds, 'broadcast');
const social = byOrigin(audioIds, 'social');
const welcome = byOrigin(audioIds, 'Opening night');
const kilnFull = byOrigin(videoIds, 'full walk');
const kilnShort = byOrigin(videoIds, 'short cut');
const glazing = byOrigin(videoIds, 'Glazing');
await apply(
  [
    { type: 'asset.update', assetId: firstCut, name: 'Canal House interview, first cut' },
    { type: 'asset.update', assetId: broadcast, name: 'Canal House interview, edit for broadcast' },
    { type: 'asset.update', assetId: social, name: 'Canal House interview, excerpt for social' },
    { type: 'asset.update', assetId: welcome, name: 'Opening night welcome' },
    { type: 'asset.update', assetId: kilnFull, name: 'Kiln tour, full walk-through' },
    { type: 'asset.update', assetId: kilnShort, name: 'Kiln tour, short cut' },
    { type: 'asset.update', assetId: glazing, name: 'Glazing demo' }
  ],
  'Name the files'
);

// ---- Players on Home: the first cut in a Compact audio block and an Audio player, the welcome in a second Audio
// player; the full kiln tour in a Video section and a Compact video block, the glazing demo in another Compact video ----
const owner = { kind: 'page', id: snapA.state.site.homePageId };
const inserted = await apply(
  [
    { type: 'node.insert', owner, parentId: null, componentId: 'block.audio' },
    { type: 'node.insert', owner, parentId: null, componentId: 'media.audio' },
    { type: 'node.insert', owner, parentId: null, componentId: 'media.audio' },
    { type: 'node.insert', owner, parentId: null, componentId: 'media.video' },
    { type: 'node.insert', owner, parentId: null, componentId: 'block.video' },
    { type: 'node.insert', owner, parentId: null, componentId: 'block.video' }
  ],
  'Add the players'
);
const ids = (inserted.results ?? []).map((r) => r.nodeId);
if (ids.length !== 6 || ids.some((i) => !i)) throw new Error(`the players did not insert: ${JSON.stringify(inserted).slice(0, 400)}`);
const play = (nodeId, prop, assetId) => ({ type: 'instance.setProp', owner, nodeId, prop, value: { assetId } });
await apply(
  [
    play(ids[0], 'audio', firstCut),
    play(ids[1], 'audio', firstCut),
    play(ids[2], 'audio', welcome),
    play(ids[3], 'url', kilnFull),
    play(ids[4], 'url', kilnFull),
    play(ids[5], 'url', glazing)
  ],
  'Choose what plays'
);
// The glazing demo is also the target of a link on Home (a button that opens the file), so its row names a player and a link.
const snapLinks = await snapshot();
const linkSlot = (() => {
  for (const n of Object.values(snapLinks.state.pages[owner.id].nodes)) {
    if (n.kind !== 'instance') continue;
    for (const [prop, v] of Object.entries(n.props ?? {}))
      if (v && typeof v === 'object' && !Array.isArray(v) && ['page', 'url', 'anchor', 'none'].includes(v.type))
        return { nodeId: n.id, prop };
  }
  return null;
})();
if (!linkSlot) throw new Error('no link on Home to point at the glazing demo');
await apply([{ type: 'instance.setProp', owner, ...linkSlot, value: { type: 'document', target: glazing } }], 'Link the glazing demo');
const snapB = await snapshot();
if ((snapB.assetUsage[firstCut] ?? 0) !== 2 || (snapB.assetUsage[kilnFull] ?? 0) !== 2 || (snapB.assetUsage[glazing] ?? 0) !== 2)
  throw new Error(`the players did not count: ${JSON.stringify(snapB.assetUsage)}`);

// ---- Drive the tabs ----
const row = (id) => win.locator(`[data-document="${id}"]`);
const toggle = (id) => row(id).locator('.doc-toggle');
/** Scrolls the panel as little as it takes to show the whole of `id`'s row, its top first when it is taller than the panel. */
const bring = async (id) => {
  await row(id).evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
  await pause(200);
};
const openFile = async (id) => {
  if ((await toggle(id).getAttribute('aria-expanded')) !== 'true') await toggle(id).click();
  await row(id).locator('.doc-body').waitFor();
  await pause(400);
  await bring(id);
};
const closeAll = async () => {
  for (const t of await win.locator('.doc-toggle[aria-expanded="true"]').all()) await t.click();
  await pause(200);
};
const openTab = async (name) => {
  await panel.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
  await win.locator('.doc-list').waitFor({ timeout: 20000 });
  await pause(400);
};
/** Opens the choice of another file to use in `id`'s places (Switch to another…), without choosing one yet. Where
 * the list scrolls from here is the app's own doing. */
const startSwitch = async (id) => {
  await row(id).locator('.doc-switch-open').click();
  await row(id).locator('.doc-choices').waitFor();
  await pause(400);
};
/** Chooses `to` as the file to play instead in `id`'s open row, without switching yet. */
const choose = async (id, to) => {
  if (!(await row(id).locator('.doc-choices').isVisible())) await startSwitch(id);
  await row(id).locator(`.doc-choices input[value="${to}"]`).check();
  await row(id).locator('.doc-choice.on').waitFor();
  await pause(600);
};
/** Switches `id`'s players to the chosen file. */
const switchTo = async (id) => {
  await row(id).locator('.doc-switch-actions .btn-primary').click();
  await pause(900);
};
const undo = async () => {
  await win.evaluate(() => window.builder.project.undo());
  await pause(800);
};
/** Sets the sidebar to `width` from its narrowest, as the separator's keys step it. */
const sidebarTo = async (width) => {
  const separator = win.getByRole('separator', { name: 'Resize sidebar' });
  await separator.focus();
  await win.keyboard.press('Home');
  for (let i = 0; i < Math.round((width - 200) / 16); i++) await win.keyboard.press('ArrowRight');
  await separator.blur();
  await pause(300);
  return panel.evaluate((el) => el.getBoundingClientRect().width);
};
const sidebar = async (steps) => {
  const separator = win.getByRole('separator', { name: 'Resize sidebar' });
  await separator.focus();
  for (let i = 0; i < Math.abs(steps); i++) await win.keyboard.press(steps < 0 ? 'ArrowLeft' : 'ArrowRight');
  await separator.blur();
  await pause(300);
  return panel.evaluate((el) => el.getBoundingClientRect().width);
};

await win.getByRole('button', { name: 'Assets', exact: true }).click();
const startWidth = await panel.evaluate((el) => el.getBoundingClientRect().width);
console.log(`sidebar width ${startWidth}`);

// ---- Audio ----
await openTab('Audio');
await shot('audio-list', `[data-document="${firstCut}"]`, { themes: ['light'] });
await openFile(firstCut);
await shot('audio-shared-open', `[data-document="${firstCut}"] .doc-body`);
await startSwitch(firstCut);
await shot('audio-shared-switching', `[data-document="${firstCut}"] .doc-choices`, { themes: ['light'] });
await choose(firstCut, social);
await shot('audio-shared-chosen', `[data-document="${firstCut}"] .doc-choice.on`);
await switchTo(firstCut);
await shot('audio-shared-switched', `aside.side-panel .doc-list`, { themes: ['light'], window: true });
await undo();
// Undone while the excerpt's row is still open, the first cut has its players back, and its row opens again.
await toggle(firstCut).and(win.locator('[aria-expanded="true"]')).waitFor({ timeout: 10000 });
await shot('audio-shared-undone', `[data-document="${firstCut}"] .doc-body`, { themes: ['light'] });
await closeAll();
await openFile(welcome);
await shot('audio-one-open', `[data-document="${welcome}"] .doc-body`, { themes: ['light'] });
await closeAll();
await openFile(broadcast);
await shot('audio-unused-open', `[data-document="${broadcast}"] .doc-body`, { themes: ['light'] });
await closeAll();

// ---- Videos ----
await openTab('Videos');
await openFile(kilnFull);
await shot('video-shared-open', `[data-document="${kilnFull}"] .doc-body`, { themes: ['light'] });
await choose(kilnFull, kilnShort);
await shot('video-shared-chosen', `[data-document="${kilnFull}"] .doc-choice.on`);
await switchTo(kilnFull);
await shot('video-shared-switched', `aside.side-panel .doc-list`, { themes: ['light'], window: true });
await undo();
await closeAll();
await openFile(glazing);
await shot('video-linked-open', `[data-document="${glazing}"] .doc-body`, { themes: ['light'] });
await choose(glazing, kilnShort);
await shot('video-linked-chosen', `[data-document="${glazing}"] .doc-choice.on`, { themes: ['light'] });
await closeAll();
await openFile(kilnShort);
await shot('video-unused-open', `[data-document="${kilnShort}"] .doc-body`, { themes: ['light'] });
await closeAll();

// ---- Audio at a wider sidebar and at its narrowest ----
await openTab('Audio');
const wide = await sidebar(16);
console.log(`wide sidebar ${wide}`);
await openFile(firstCut);
await choose(firstCut, social);
await shot('audio-shared-chosen-wide', `[data-document="${firstCut}"] .doc-choice.on`, { themes: ['light'] });
await closeAll();
const narrow = await sidebar(-40);
if (narrow > 205) throw new Error(`the sidebar did not narrow: ${narrow}`);
await openFile(firstCut);
await choose(firstCut, social);
await shot('audio-shared-chosen-narrow', `[data-document="${firstCut}"] .doc-choice.on`, { themes: ['light'] });
await closeAll();
await openTab('Videos');
await openFile(kilnFull);
await choose(kilnFull, kilnShort);
await shot('video-shared-chosen-narrow', `[data-document="${kilnFull}"] .doc-choice.on`, { themes: ['light'] });
await closeAll();

// ---- A longer library near the usual width (the separator's keys step 16 px from 200, so 264): six more
// recordings, so the choice is narrowed by name ----
const near = await sidebarTo(264);
if (Math.abs(near - 264) > 2) throw new Error(`the sidebar did not return to 264: ${near}`);
await openTab('Audio');
await importKind(
  [
    wav('Studio tour narration.wav', 42, 294),
    wav('Client story, Fernhill Yoga.wav', 64, 349),
    wav('Client story, Old Mill Physio.wav', 58, 370),
    wav('Planning a kitchen, episode 1.wav', 95, 415),
    wav('Small workplaces, episode 2.wav', 88, 466),
    wav('Room tone for the gallery.wav', 30, 262)
  ],
  'audio'
);
await pause(800);
await openFile(firstCut);
await startSwitch(firstCut);
await shot('audio-many-switching', `[data-document="${firstCut}"] .doc-choices-find`, { themes: ['light'] });
await row(firstCut).locator('.doc-choices-find input').fill('interview');
await pause(400);
await choose(firstCut, broadcast);
await shot('audio-many-chosen', `[data-document="${firstCut}"] .doc-choice.on`, { themes: ['light'] });
await closeAll();

// ---- Last, so no other capture shows its warning: the glazing demo's file leaves the project folder, as the app
// finds it, while its player and link still use it ----
await openTab('Videos');
rmSync(join(snapB.dir, assets[glazing].file), { force: true });
await row(glazing).locator('.doc-state.gone').waitFor({ timeout: 30000 });
await openFile(glazing);
await shot('video-missing-open', `[data-document="${glazing}"] .asset-missing`, { themes: ['light'] });

await app.close();
if (errors.length) throw new Error(`page errors: ${errors.join('\n')}`);
const files = readdirSync(OUT).filter((f) => f.startsWith('media-') && f.endsWith('.png'));
if (files.length < written.length) throw new Error(`expected ${written.length} captures in ${OUT}, found ${files.length}`);
console.log(`asset media replace capture: ${written.length} images in ${OUT}`);
cleanup();
