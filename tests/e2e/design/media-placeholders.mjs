// Design capture harness for newly inserted media sections (#6771): Video, Map, Carousel and Embed inserted from
// Insert > Media on a Business site, with both docks open at the canvas's fit zoom, each untouched, then given an
// address it can't use, then finished; the untouched ones again at Phone size and in a dark editor; and what the
// placeholder's own button opens in the inspector. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/media-placeholders.mjs
//
// Each capture is verified on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `media-{state}--{theme}.png`.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clickPreview, createProject, eventually, launch, openInspector } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('media placeholders capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'media-placeholders');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-media-')));

const { app, win, errors } = await launch(WORK);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

const frame = await createProject(win, {
  name: 'Fieldwork Interiors',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: true
});
await pause(1500);
await openInspector(win);
const snapshot = async () => (await win.evaluate(() => window.builder.project.snapshot())).state;
const s0 = await snapshot();
const home = s0.site.homePageId;
const owner = { kind: 'page', id: home };
const apply = async (operations, label) => {
  const r = await win.evaluate(([operations, label]) => window.builder.project.apply({ operations }, { label }), [operations, label]);
  if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
  return r.results;
};
const placedOf = async (componentId) => {
  const s = await snapshot();
  return Object.values(s.pages[home].nodes).filter(
    (n) => n.kind === 'instance' && s.components[n.definitionId]?.componentId === componentId
  );
};
const section = (id) => frame.locator(`[data-so-node="${id}"]`).first();

/** The editor window, checked: the section is on the canvas and `check` (in the editor) is visible. */
async function shot(state, { id, check = '#dock-panel-inspect', themes = ['light'] } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(700, 6);
    await pause(400);
    if (
      id &&
      !(await section(id)
        .isVisible()
        .catch(() => false))
    )
      throw new Error(`state "${state}": section ${id} is not on the canvas; refusing to write`);
    if (
      !(await win
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false))
    )
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `media-${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

/** Bring a section into view, selected, the way an author does: a click on its heading. */
async function select(id) {
  await section(id).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await pause(300);
  await clickPreview(win, section(id).locator(':is(h1, h2, h3)').first());
  await pause(600);
  await section(id).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await pause(500);
}

// ---- Insert each from Insert > Media, as the issue did: after the section before it ----
await win.getByRole('button', { name: 'Insert', exact: true }).click();
await pause(400);
const media = win.locator('.side-panel-view:not([hidden]) .insert-group[data-kind="section"]', {
  has: win.locator('.insert-head', { hasText: /^Media$/ })
});
// Start after the page's first section, so the new sections sit in the page rather than past its end.
const first = Object.values(s0.pages[home].nodes).find((n) => n.kind === 'instance');
if (first) await select(first.id);

const KINDS = [
  ['video', 'Video', 'media.video'],
  ['map', 'Map', 'media.map'],
  ['carousel', 'Carousel', 'media.carousel'],
  ['embed', 'Embed', 'media.embed']
];
const ids = {};
for (const [key, name, componentId] of KINDS) {
  await media
    .locator('.insert-tile.section', { has: win.locator('strong', { hasText: new RegExp(`^${name}$`) }) })
    .first()
    .click();
  await eventually(async () => {
    if ((await placedOf(componentId)).length !== 1) throw new Error(`no ${name} on Home yet`);
  }, 20000);
  ids[key] = (await placedOf(componentId))[0].id;
  await pause(1500);
  await section(ids[key]).evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await pause(600);
  await shot(`${key}-untouched`, { id: ids[key], themes: key === 'video' ? ['light', 'dark'] : ['light'] });
}

// ---- The placeholder's own way in (once it has one): what it opens in the inspector ----
for (const [key] of KINDS) {
  const action = section(ids[key]).locator('[data-so-media-action]').first();
  if (!(await action.count())) {
    console.log(`note: the ${key} placeholder has no action button yet`);
    continue;
  }
  await select(ids[key]);
  await clickPreview(win, action);
  await pause(900);
  await shot(`${key}-action`, { id: ids[key] });
  await win.keyboard.press('Escape');
  await pause(300);
}

// ---- Phone size, untouched ----
await win.locator('.toolbar [role="radio"][aria-label="Phone"]').click();
await pause(2000);
for (const key of ['video', 'map', 'carousel', 'embed']) {
  await select(ids[key]);
  await shot(`${key}-phone`, { id: ids[key] });
}
await win.locator('.toolbar [role="radio"][aria-label="Desktop"]').click();
await pause(2000);

// ---- Incomplete: an address it can't use ----
await apply(
  [{ type: 'instance.setProp', owner, nodeId: ids.video, prop: 'url', value: 'https://example.com/our-studio-tour' }],
  'Video address'
);
await apply([{ type: 'instance.setProp', owner, nodeId: ids.map, prop: 'address', value: '14 Harbour Lane, Bristol' }], 'Map address');
await pause(2500);
await select(ids.video);
await shot('video-incomplete', { id: ids.video });
await select(ids.map);
await shot('map-incomplete', { id: ids.map });
// The placeholder's way back from a failed attempt: the address to type over, the coordinate that is missing.
for (const key of ['video', 'map']) {
  await select(ids[key]);
  await clickPreview(win, section(ids[key]).locator('[data-so-media-action]').first());
  await pause(900);
  await shot(`${key}-incomplete-action`, { id: ids[key] });
}

// ---- Ready ----
const photos = Object.values(s0.assets.assets).filter((a) => a.kind === 'image' && /\.(jpe?g|webp|png)$/i.test(a.file));
await apply(
  [
    { type: 'instance.setProp', owner, nodeId: ids.video, prop: 'url', value: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ' },
    { type: 'instance.setProp', owner, nodeId: ids.map, prop: 'latitude', value: '51.4545' },
    { type: 'instance.setProp', owner, nodeId: ids.map, prop: 'longitude', value: '-2.5879' },
    {
      type: 'instance.setProp',
      owner,
      nodeId: ids.carousel,
      prop: 'slides',
      value: photos
        .slice(0, 4)
        .map((a, i) => ({ id: `s${i + 1}`, image: { assetId: a.id, alt: `Project ${i + 1}` }, caption: `Project ${i + 1}` }))
    }
  ],
  'Finish media'
);
await pause(3000);
for (const key of ['video', 'map', 'carousel']) {
  await select(ids[key]);
  await shot(`${key}-ready`, { id: ids[key] });
}

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.startsWith('media-') && f.endsWith('.png')).length;
console.log(`media placeholders capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
