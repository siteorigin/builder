// Design capture for a finished local export and Recent exports (#6865). Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/export-receipt.mjs
//
// Drives the real (built) app through the deliveries an author makes for a handoff, each exported from the dialog so
// its result shows as the author sees it: an editable project and a website as ZIP files, a published-content-only
// handoff, and a website folder with its preview running. Then it edits the Home heading and opens the dialog again, to
// show the same exports on return. Writes `{state}--{theme}.png`, cropped to the dialog; each capture checks its state
// on screen after it settles and throws rather than writing a wrong image.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, scratch, withTimeout } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('export receipt capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'export-receipt');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
// A real build can take minutes while the machine is busy.
const BUILD_MS = 600000;

const { WORK, cleanup } = scratch('design-export-receipt');
const { app, win, errors } = await launch(WORK);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const modal = win.getByRole('dialog', { name: 'Publish your website' });
const websiteCard = modal.getByRole('button', { name: /Website files, ready to upload/ });
const sourceCard = modal.getByRole('button', { name: /^Editable project/ });

/** The dialog with a margin of the window around it, so its edge and shadow read. */
async function modalClip() {
  const box = await win.locator('.modal').boundingBox();
  const size = win.viewportSize();
  const x = Math.max(0, Math.floor(box.x - 16));
  const y = Math.max(0, Math.floor(box.y - 16));
  return {
    x,
    y,
    width: Math.min(size.width - x, Math.ceil(box.width + 32)),
    height: Math.min(size.height - y, Math.ceil(box.height + 32))
  };
}

/** Capture a state; `check` must be visible at the moment of capture, in each theme. */
async function shot(state, check, themes = BOTH, { reveal = false } = {}) {
  // `reveal` scrolls the checked element to the top of the dialog body, for a state below the dialog's first screen.
  if (reveal)
    await win
      .locator(check)
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'start' }));
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await win.mouse.move(4, 4);
    await pause(280);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await modalClip() });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function openDialog() {
  await win.locator('.export-btn').click();
  await modal.waitFor();
  await modal.getByRole('tab', { name: 'Export files' }).click();
  await pause(300);
}
async function closeDialog() {
  await modal.getByRole('button', { name: 'Close', exact: true }).last().click();
  await modal.waitFor({ state: 'detached' });
}
async function format(name) {
  await modal.getByRole('radio', { name, exact: true }).click();
  await pause(150);
}
async function publishedOnly(on) {
  const toggle = modal.getByRole('switch', { name: 'Published content only' });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await pause(150);
}
/** Start an export from its card and wait for the dialog's verdict on it. */
async function exportFrom(card, verdict) {
  await card.click();
  const done = modal.getByRole('status').filter({ hasText: verdict });
  await withTimeout(done.first().waitFor({ timeout: BUILD_MS }), BUILD_MS + 5000, `The export (${verdict})`);
  await pause(600);
}
async function backToOptions() {
  await modal.getByRole('button', { name: 'Back to export options' }).click();
  await pause(300);
}

// ---- Project: the business starter (sample contact details, a contact form with no form service), exported into a
// client folder whose path is realistically long ----
const sites = join(WORK, 'sites');
await createProject(win, { name: 'Alder and Finch', parentDir: sites, starter: 'business', sampleImages: true });
{
  // Five pages, and a contact form not connected to a form service yet: the note an author must pass on with the files.
  const state = (await win.evaluate(() => window.builder.project.snapshot())).state;
  const contact = Object.values(state.pages).find((p) => p.route === '/contact/');
  if (!contact) throw new Error('the starter has no Contact page');
  const r = await win.evaluate(
    (operations) => window.builder.project.apply({ operations }, { label: 'Add pages and a form' }),
    [
      { type: 'page.create', pageId: 'pg_cottages', title: 'Cottages', route: '/cottages/' },
      { type: 'page.create', pageId: 'pg_flats', title: 'City flats', route: '/city-flats/' },
      { type: 'node.insert', owner: { kind: 'page', id: contact.id }, componentId: 'contact.form', props: { endpoint: '' } }
    ]
  );
  if (!r?.ok) throw new Error(`the pages and form were not added: ${JSON.stringify(r?.error)}`);
  await pause(800);
}
const exportsDir = join(WORK, 'Documents', 'Alder and Finch', 'ready-to-host');
mkdirSync(exportsDir, { recursive: true });
// Stand in for the native dialogs, each ZIP named as the author named it, and keep Finder and the browser closed.
await app.evaluate(
  ({ dialog, shell }, { parent, names }) => {
    const queue = [...names];
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [parent] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: `${parent}/${queue.shift() ?? 'extra.zip'}` });
    shell.showItemInFolder = () => undefined;
    shell.openExternal = async () => undefined;
  },
  { parent: exportsDir, names: ['studio-complete.zip', 'alder-static.zip', 'handoff-editable.zip'] }
);
await pause(1200);

// ---- An editable project and the website as ZIP files, as the author makes them before a handoff ----
await openDialog();
await format('ZIP file');
await exportFrom(sourceCard, /^Editable project exported\./);
await backToOptions();
await exportFrom(websiteCard, /^Exported \d+ pages/);
// The website ZIP just made: no preview, the hosting guide, the editable project under Recent exports.
await shot('site-zip-done', '.modal .export-done', LIGHT);
await backToOptions();

// ---- The handoff: published content only, as a ZIP file ----
await publishedOnly(true);
await exportFrom(sourceCard, /^Editable project exported\./);
await shot('handoff-done', '.modal .export-done');
await backToOptions();
await publishedOnly(false);

// ---- The website folder to check in the browser: its preview runs until the project closes ----
await format('Folder');
await exportFrom(websiteCard, /^Exported \d+ pages/);
await modal.getByRole('button', { name: 'Preview in browser' }).first().waitFor();
await shot('site-done', '.modal .export-done');
// Below the result: the hosting guide and the earlier exports.
await win.locator('.modal-body').evaluate((el) => (el.scrollTop = el.scrollHeight));
await shot('site-done-below', '.modal .export-history li:last-child', LIGHT);
await closeDialog();

// ---- Return after changing the Home heading ----
{
  const state = (await win.evaluate(() => window.builder.project.snapshot())).state;
  const home = Object.values(state.pages).find((p) => p.route === '/');
  if (!home) throw new Error('the starter has no Home page');
  let hero = null;
  const walk = (v) => {
    if (hero || !v || typeof v !== 'object') return;
    if (typeof v.id === 'string' && v.props && typeof v.props.heading === 'string') hero = v;
    else for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(home);
  if (!hero) throw new Error('the Home page has no heading to change');
  const r = await win.evaluate((op) => window.builder.project.apply({ operations: [op] }, { label: 'Change the Home heading' }), {
    type: 'instance.setProp',
    owner: { kind: 'page', id: home.id },
    nodeId: hero.id,
    prop: 'heading',
    value: 'Cottages and city flats, cared for'
  });
  if (!r?.ok) throw new Error(`the Home heading did not change: ${JSON.stringify(r?.error)}`);
  await pause(1200);
}
await openDialog();
await modal.getByRole('region', { name: 'Recent exports' }).getByRole('listitem').nth(3).waitFor();
// What the dialog shows first on return, then the exports themselves.
await shot('return-top', '.modal [role="tab"][aria-selected="true"]', LIGHT);
await shot('return-history', '.modal .export-history h3', BOTH, { reveal: true });
await closeDialog();

// ---- A short window: the finished website folder export, from the dialog again ----
await win.setViewportSize({ width: 1024, height: 640 });
await pause(300);
await openDialog();
await format('Folder');
await exportFrom(websiteCard, /^(Exported|Updated the website folder with) \d+ pages/);
await shot('site-done-small', '.modal .export-done', LIGHT);
// The exports made before the Home heading changed, under the updated website: each still holds the old heading.
await shot('update-history', '.modal .export-history h3', LIGHT, { reveal: true });
await closeDialog();
await win.setViewportSize({ width: 1440, height: 900 });

await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`export receipt capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
