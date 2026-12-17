// Design capture for Project health's route through a busy pre-launch review (#6777): the business starter with an
// empty video and map section, its sample contact details and content, and Search & AI findings; the dialog after a
// jump down to Search & AI and to the responsive check; coming back after showing a warning on its page; coming back
// after one warning is resolved; a narrower window; and a project that checks out. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/project-health-route.mjs
//
// Drives the real (built) app and writes `{state}--{theme}.png`. The empty sections are placed and taken away with
// ordinary edits, so the project's own check finds them. Every capture checks its state on screen after it settles and
// throws rather than writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('project health route capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'project-health-route');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-health-route-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const W = 1440;
const H = 900;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
win.setDefaultTimeout(60000);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: W, height: H });
await win.waitForSelector('.welcome', { timeout: 120000 });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

async function region(area) {
  const vp = win.viewportSize();
  if (area === 'window') return undefined;
  const b = await win.locator('.modal').first().boundingBox();
  const x = Math.max(0, Math.floor(b.x - 20));
  const y = Math.max(0, Math.floor(b.y - 20));
  return { x, y, width: Math.min(vp.width - x, Math.ceil(b.width + 40)), height: Math.min(vp.height - y, Math.ceil(b.height + 40)) };
}

/** Capture a state; `check` (and `text`, when given) must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, area = 'modal', text = null } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(8, 8);
    await pause(250);
    const target = text ? win.locator(check, { hasText: text }).first() : win.locator(check).first();
    await target.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
    if (!(await target.isVisible().catch(() => false))) {
      await win.screenshot({ path: join(OUT, `${state}--${theme}.failed.jpg`), type: 'jpeg' }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render "${check}"${text ? ` with "${text}"` : ''}; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(area === 'window' ? {} : { clip: await region(area) }) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const pageNamed = (snap, title) => {
  const p = Object.values(snap.state.pages).find((x) => x.title === title);
  if (!p) throw new Error(`no page called ${title}`);
  return p;
};
const openHealth = async () => {
  await win.locator('.status-bar button.problems').click();
  await win.locator('.modal').first().waitFor();
  // Search & AI readiness is worked out in the project worker: its list arrives a moment after the dialog.
  await win.locator('.modal [data-group="seo"]').first().waitFor({ timeout: 30000 });
  await pause(500);
};
const closeHealth = async () => {
  await win.keyboard.press('Escape');
  await win.locator('.modal').first().waitFor({ state: 'detached' });
  await pause(250);
};
/** Go to a section through the overview, which must then mark it as the one being read. */
async function goTo(label) {
  const item = win.locator('.modal .health-nav .health-nav-item', { hasText: label }).first();
  await item.click();
  await pause(900);
  if ((await item.getAttribute('aria-current')) !== 'location') throw new Error(`the overview did not mark ${label} as current`);
}

// ---- The business starter, with an empty video and map on Home ----
const sites = join(WORK, 'sites');
const created = await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Fieldwork Interiors', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
if (!created?.ok) throw new Error(`project creation failed: ${created?.message}`);
await win.waitForSelector('.editor', { timeout: 120000 });
await frame.locator('h1').first().waitFor({ timeout: 240000 });
await pause(2000);

async function apply(operations, label) {
  const r = await win.evaluate(({ operations, label }) => window.builder.project.apply({ operations }, { label }), { operations, label });
  if (!r?.ok) throw new Error(`${label} failed: ${JSON.stringify(r?.error ?? r)}`);
  await pause(600);
  return r;
}
const warned = async (n) => {
  for (let i = 0; i < 40; i++) {
    const t =
      (await win
        .locator('.status-bar button.problems')
        .textContent()
        .catch(() => '')) ?? '';
    if (n === 0 ? !/warning/i.test(t) : new RegExp(`${n} warning`).test(t)) return;
    await pause(500);
  }
  throw new Error(`the status bar never counted ${n} warnings`);
};

// An empty Video and an empty Map on Home, placed as any author places a section: the project's own check finds them.
const homeOwner = { kind: 'page', id: pageNamed(await snapshot(), 'Home').id };
await apply(
  [
    { type: 'node.insert', owner: homeOwner, index: 2, componentId: 'media.video' },
    { type: 'node.insert', owner: homeOwner, index: 3, componentId: 'media.map' }
  ],
  'Add a video and a map'
);
await warned(2);
await openHealth();
await shot('busy-open', '.modal .health-row.warn', { text: 'no video' });

// The summary's next step: the first warning, marked as arrived at, its action focused.
await win.locator('.modal .health-summary .btn-primary').click();
await pause(900);
if (!(await win.locator('.modal .health-row.arrived').count())) throw new Error('the next step marked no row as arrived at');
await shot('next-arrived', '.modal .health-row.arrived', { themes: LIGHT });

await goTo('Search & AI');
await shot('busy-seo', '.modal [data-group="seo"] h3', { themes: LIGHT });

await goTo('Responsive layout');
// Working in a section at the list's end keeps it the one marked.
await win.locator('.modal [data-group="responsive"] select').first().focus();
await win.locator('.modal [data-group="responsive"] h3').click();
await pause(400);
const marked = await win.locator('.modal .health-nav [aria-current]').textContent();
if (!/Responsive/.test(marked ?? '')) throw new Error(`working in Responsive layout marked ${marked}`);
await shot('busy-responsive', '.modal [data-group="responsive"] h3', { themes: LIGHT });

// ---- Away to the page from a warning, and back ----
await goTo('Warnings');
await win.locator('.modal .health-row.warn', { hasText: 'no video' }).first().getByRole('button', { name: 'Show on page' }).click();
await win.locator('.modal').first().waitFor({ state: 'detached' });
await pause(1200);
await openHealth();
await shot('resume', '.modal .health-summary button', { themes: LIGHT, text: 'Carry on' });

// ---- Away again, and back once the video is dealt with: a warning fewer, and the place carried on from ----
await win.locator('.modal .health-row.warn', { hasText: 'no video' }).first().getByRole('button', { name: 'Show on page' }).click();
await win.locator('.modal').first().waitFor({ state: 'detached' });
await pause(800);
{
  // The video section is taken away, as an author who has no video to show would.
  const home = pageNamed(await snapshot(), 'Home');
  const video = Object.entries(home.nodes).find(([, n]) => n.kind === 'instance' && /media\.video$/.test(n.definitionId));
  if (!video) throw new Error('the video section is not on Home');
  await apply([{ type: 'node.remove', owner: homeOwner, nodeId: video[0] }], 'Remove the video');
  await warned(1);
}
await openHealth();
await shot('resolved-one', '.modal .health-summary', { themes: BOTH, text: 'no longer listed' });
// Carrying on lands on what is next in the list, the map, with its own action focused.
await win.locator('.modal .health-summary button', { hasText: 'Carry on' }).click();
await pause(900);
const focused = await win.evaluate(() => document.activeElement?.closest('.health-row')?.textContent ?? '');
if (!/no map/.test(focused)) throw new Error(`carrying on focused ${focused || 'nothing in a row'}, not the map`);
await shot('carried-on', '.modal .health-row.warn', { themes: LIGHT, text: 'no map' });
await closeHealth();

// ---- A narrow window: the overview runs along the top ----
await win.setViewportSize({ width: 960, height: 700 });
await pause(500);
await openHealth();
await shot('busy-narrow', '.modal .health-row.warn', { themes: LIGHT, area: 'window', text: 'no map' });
await closeHealth();
await win.setViewportSize({ width: W, height: H });
await pause(500);

// ---- A project that checks out: the sample details kept, the sample content kept, the sections filled ----
{
  const home = pageNamed(await snapshot(), 'Home');
  const map = Object.entries(home.nodes).find(([, n]) => n.kind === 'instance' && /media\.map$/.test(n.definitionId));
  if (map) await apply([{ type: 'node.remove', owner: homeOwner, nodeId: map[0] }], 'Remove the map');
  await warned(0);
}
await openHealth();
const sampleRow = win.locator('.modal .health-row[data-item^="contact:"]');
for (let kept = 0; (await sampleRow.count()) && kept < 4; kept++) {
  await sampleRow.first().getByRole('button', { name: 'Keep it' }).click();
  await pause(250);
}
const keepAllSamples = win.locator('.modal [data-group="samples"] .health-group-head button', { hasText: 'Keep all' });
if (await keepAllSamples.count()) {
  await keepAllSamples.click();
  await win.locator('.modal [data-group="samples"]').waitFor({ state: 'detached' });
}
await closeHealth();
await openHealth();
await shot('clean', '.modal .health-summary', { themes: BOTH });
await closeHealth();

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`project health route capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
