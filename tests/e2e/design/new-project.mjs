// Design capture for creating a project and the dialogs around it: New project (starting point, name, location,
// website tools), setup progress, failures, Trust this project, and unpacking a project ZIP file. Opt-in only,
// never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/new-project.mjs
//
// Drives the real (built) app and writes `{state}--{theme}.png`. It shows New project as a packaged build offers it
// (the development-only Component showcase left out); `new-dev-starters` shows a development run's showcase beside the search. The main process's own IPC handlers are swapped for
// fixtures, so a state that normally lasts a moment (a step of setup, a project opening) holds still with realistic
// names and paths. Every capture checks its state on screen after it settles and throws rather than writing a wrong
// image. Reduced motion is emulated so spinners and dialog entrances cannot blur a frame. Dialog states are cropped
// to the dialog with a margin of the window behind it; `full` states are the whole window.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('new project capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// Defaults to a folder under the OS temp folder; set DESIGN_CAPTURE_DIR to keep the images elsewhere.
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'new-project');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-new-project');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const FULL = { width: 1440, height: 900 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.

const { app, win, errors } = await launch(WORK);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const home = '/Users/alex/Websites';
const RECENTS = [
  { name: 'Harbour Lane Studio', dir: `${home}/harbour-lane-studio`, openedAt: new Date(Date.now() - 4 * 60000).toISOString() },
  { name: 'Tide & Timber', dir: `${home}/tide-and-timber`, openedAt: new Date(Date.now() - 26 * 3600000).toISOString() }
];
const LONG_NAME = 'Kōwhai Garden Supplies & Landscaping Co-operative';
const TRUST = { name: 'Harbour Lane Studio', dir: '/Users/alex/Downloads/harbour-lane-studio', reason: 'new' };
const TRUST_LONG = {
  name: 'Kōwhai Garden Supplies & Landscaping Co-operative of the Greater Wellington Region',
  dir: '/Users/alex/Downloads/from-client/2026/final-handover/kowhai-garden-supplies-and-landscaping-co-operative-of-the-greater-wellington-region',
  reason: 'unpacked'
};
// The main process's own messages for these failures (src/main/controller.ts).
const CREATE_ERROR = '/Users/alex/Websites/harbour-lane-studio already exists and is not empty. Choose another name or folder.';
const NO_PERMISSION =
  'SiteOrigin Builder does not have permission to write to that folder. Choose a folder in your projects folder and try again.';

// The renderer's seam: every channel it reads for this flow answers from a fixture the script controls.
await app.evaluate(({ ipcMain }) => {
  const c = (globalThis.__capture = { recents: [], tools: 'local', open: { ok: false }, create: 'hold', attempt: null, dev: false });
  // A held answer is kept referenced: a promise nothing holds is collected, and Electron then rejects the request with
  // "reply was never sent", which ends the state being held (Trust and open's dialog closed with a toast).
  const held = (globalThis.__held = []);
  const hold = () => new Promise((resolve) => held.push(resolve));
  const swap = (channel, fn) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, fn);
  };
  swap('projects:recents', () => c.recents);
  swap('projects:removeRecent', () => undefined);
  swap('projects:websiteTools', () => (c.tools === 'hold' ? hold() : c.tools));
  swap('projects:open', () => (c.open === 'hold' ? hold() : c.open));
  swap('projects:create', (_e, opts) => {
    c.attempt = opts.attempt;
    return c.create === 'hold' ? hold() : c.create;
  });
  swap('projects:cancelCreate', () => undefined);
  swap('projects:cancelOpen', () => undefined);
  swap('projects:trustAndOpen', () => hold());
  swap('dialogs:defaultProjectsFolder', () => '/Users/alex/Websites');
  // The fictional projects folder passes the destination check, so the ordinary form shows no problem; a capture of
  // the check's own answer sets `destination`.
  swap('projects:checkCreateDestination', () => c.destination ?? null);
  // Packaged unless a capture asks for a development run, which offers the development-only starters too.
  swap('app:info', () => ({ version: '1.0.0', platform: process.platform, dev: c.dev }));
});

const send = (channel, payload) =>
  app.evaluate(
    ({ BrowserWindow }, { channel, payload }) => {
      const p = channel === 'create:progress' ? { ...payload, attempt: globalThis.__capture.attempt } : payload;
      BrowserWindow.getAllWindows()[0].webContents.send(channel, p);
    },
    { channel, payload }
  );

/** A fresh renderer over the given fixtures, so no state leaks from the capture before it. */
async function fresh(fixture = {}, viewport = FULL) {
  await app.evaluate(
    (_, f) =>
      Object.assign(
        globalThis.__capture,
        { recents: [], tools: 'local', open: { ok: false }, create: 'hold', attempt: null, dev: false, destination: null },
        f
      ),
    fixture
  );
  await win.setViewportSize(viewport);
  await win.reload();
  await win.waitForSelector('.welcome');
  await win.mouse.move(viewport.width - 4, viewport.height - 4);
  await pause(150);
}

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await pause(200);
}

/** The dialog and a margin of the window behind it, inside the viewport. */
async function dialogClip(margin = 40) {
  const box = await win.locator('.modal').first().boundingBox();
  const vp = win.viewportSize();
  if (!box) throw new Error('no dialog to crop to');
  const x = Math.max(0, Math.floor(box.x - margin));
  const y = Math.max(0, Math.floor(box.y - margin));
  return {
    x,
    y,
    width: Math.min(vp.width - x, Math.ceil(box.width + margin * 2)),
    height: Math.min(vp.height - y, Math.ceil(box.height + margin * 2))
  };
}

/**
 * Capture a state in each theme; `check` must be visible, and `text` in it, at the moment of capture. Images are
 * cropped to the dialog unless `full`. Previews load asynchronously, so `ready` names what is still loading and must
 * be gone.
 */
async function shot(state, check, { themes = BOTH, text = null, full = false, ready = null } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await pause(120);
    const target = win.locator(check).first();
    if (!(await target.isVisible().catch(() => false)))
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    if (text && !(await target.innerText()).includes(text))
      throw new Error(`state "${state}" (${theme}) is missing "${text}"; refusing to write`);
    if (ready)
      await win
        .locator(ready)
        .first()
        .waitFor({ state: 'detached', timeout: 8000 })
        .catch(() => {
          throw new Error(`state "${state}" (${theme}) still shows "${ready}"; refusing to write`);
        });
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(full ? {} : { clip: await dialogClip() }) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const openNew = async () => {
  await win.locator('.welcome-action', { hasText: 'New project' }).click();
  await win.waitForSelector('.design-grid');
  await pause(200);
};
/** A design opened from the gallery, then used: the second step, Name your site (#4988). */
const useDesign = async (name = 'Business') => {
  await win.locator('.design-grid').getByRole('button', { name, exact: true }).click();
  await win.getByRole('button', { name: 'Use this design' }).click();
  await win.waitForSelector('#new-project-name');
  await pause(150);
};
const openOptions = async () => {
  const options = win.getByRole('button', { name: 'Project options' });
  if ((await options.getAttribute('aria-expanded')) !== 'true') await options.click();
  await pause(100);
};
/** The dialog's layout, logged with each window size. */
const metrics = (label) =>
  win
    .evaluate(() => {
      const b = document.querySelector('.modal-body');
      const m = document.querySelector('.modal');
      return { over: b.scrollHeight - b.clientHeight, modal: Math.round(m.getBoundingClientRect().height), vh: innerHeight };
    })
    .then((m) => console.log('metrics', label, JSON.stringify(m)));
const nameIt = (name = 'Harbour Lane Studio') => win.fill('#new-project-name', name);
// The pointer leaves Create once it is pressed, so a returning form never shows it hovered.
const create = async () => {
  await win.getByRole('button', { name: /^Create/ }).click();
  await win.mouse.move(4, 4);
};
const step = async (s, message, detail) => {
  await send('create:progress', { step: s, message, detail });
  await pause(150);
};
// Starter artwork still loading its theme thumbnails.
const ART = '.new-project-form [data-loading]';
const sideways = () => win.locator('.modal-body').evaluate((b) => b.scrollWidth - b.clientWidth);

// ---- New project: Choose a design ----
await fresh({ recents: RECENTS });
await openNew();
await shot('new-default', '.design-grid', { full: true, ready: ART });

// A design opened from the gallery: its pages, what it includes, its theme's other starting points and its styles.
await win.locator('.design-grid').getByRole('button', { name: 'Business', exact: true }).click();
await win.waitForSelector('.np-preview');
await shot('new-preview', '.np-preview', { themes: BOTH, ready: ART });

// The blank site, opened from beside the search.
await win.getByRole('button', { name: 'Back to designs' }).click();
await win.getByRole('dialog').getByRole('button', { name: 'Start from a blank site' }).click();
await shot('new-blank', '.np-preview', { themes: LIGHT, text: 'Blank site', ready: ART });

// A development run offers the Component showcase apart from the gallery.
await fresh({ recents: RECENTS, dev: true });
await openNew();
// The gallery's tools, whichever line the other ways to start end: the first when there is no theme or order to choose.
await shot('new-dev-starters', '.np-gallery-tools', { themes: LIGHT, text: 'Component showcase', ready: ART });

// ---- New project: Name your site ----
await fresh({ recents: RECENTS });
await openNew();
await useDesign();
await nameIt();
// The folder is checked a moment after the name is typed: once it has answered, the ordinary form shows no problem.
const noProblem = async (state) => {
  await pause(600);
  const alert = win.locator('.modal [role="alert"]');
  if (await alert.count()) throw new Error(`state "${state}" shows a problem: ${await alert.first().innerText()}; refusing to write`);
};
await noProblem('new-filled');
await shot('new-filled', '#new-project-name', { ready: ART });
await openOptions();
await noProblem('new-options');
await shot('new-options', '#new-project-options', { themes: LIGHT, ready: ART });
// Where Create sits with an ordinary name: a name long enough to wrap the folder must not move it.
const createAt = () =>
  win
    .getByRole('button', { name: /^Create/ })
    .boundingBox()
    .then((b) => Math.round(b.y));
const createY = await createAt();

// Shorter windows, down to the window's minimum size: the gallery wraps and scrolls down, never sideways, and the
// naming step fits without scrolling.
for (const [label, width, height] of [
  ['wide', 1440, 900],
  ['short', 1280, 800],
  ['shorter', 1280, 730],
  ['minimum', 1100, 700]
]) {
  await fresh({ recents: RECENTS }, { width, height });
  await openNew();
  await shot(`new-${label}`, '.design-grid', { themes: LIGHT, full: true, ready: ART });
  if ((await sideways()) > 1) throw new Error(`the gallery scrolls sideways in a ${width}x${height} window`);
  await useDesign();
  await nameIt();
  await openOptions();
  await metrics(`${width}x${height}`);
  const over = await win.locator('.modal-body').evaluate((b) => b.scrollHeight - b.clientHeight);
  if (over > 1) throw new Error(`the naming step scrolls in a ${width}x${height} window (${over}px over)`);
}

// A long name: the destination folder and everything that repeats the name.
await fresh({ recents: RECENTS });
await openNew();
await useDesign();
await nameIt(LONG_NAME);
await openOptions();
await shot('new-long-name', '#new-project-options', { themes: LIGHT, ready: ART });
if ((await createAt()) !== createY) throw new Error(`Create moved when the folder wrapped (${createY} → ${await createAt()})`);

await fresh({ recents: RECENTS, tools: 'download' });
await openNew();
await useDesign();
await nameIt();
await shot('new-download', '#new-project-tools-note', { ready: ART });
await metrics('download 1440x900');
// The note on what happens offline sits whole in the footer beside Create, and the body does not scroll.
{
  const m = await win.evaluate(() => {
    const b = document.querySelector('.modal-body');
    const n = document.getElementById('new-project-tools-note').getBoundingClientRect();
    const f = document.querySelector('.modal-foot').getBoundingClientRect();
    return { over: b.scrollHeight - b.clientHeight, out: Math.max(f.top - n.top, n.bottom - f.bottom) };
  });
  if (m.over > 1 || m.out > 0.5) throw new Error(`the offline note is cut, or the form scrolls, at 1440x900 (${JSON.stringify(m)})`);
}

await fresh({ recents: RECENTS, tools: 'hold' });
await openNew();
await useDesign();
await nameIt();
await shot('new-checking', '[data-tools="checking"]', { themes: LIGHT });

await fresh({ recents: RECENTS, create: { ok: false, message: CREATE_ERROR } });
await openNew();
await useDesign();
await nameIt();
await create();
await pause(250);
await shot('new-error', '.modal [role="alert"]', { text: 'already exists', ready: ART });
if (await win.getByRole('button', { name: /^Create/ }).isEnabled())
  throw new Error('Create is offered again for a folder already found taken');

// A failure about the chosen location: Project options opens with the reason beside the folder.
await fresh({ recents: RECENTS, tools: 'download', create: { ok: false, message: NO_PERMISSION } });
await openNew();
await useDesign();
await nameIt();
await create();
await pause(250);
await shot('new-setup-failed', '.modal [role="alert"]', { themes: LIGHT, text: 'write to' });
if ((await win.getByRole('button', { name: 'Project options' }).getAttribute('aria-expanded')) !== 'true')
  throw new Error('Project options stayed closed for a problem with the folder');
if (await win.getByRole('button', { name: /^Create/ }).isEnabled())
  throw new Error('Create is offered again for a folder found unwritable');

// Setup canceled: main answers with its own "Cancelled." and the form comes back, which is no failure.
await fresh({ recents: RECENTS, create: { ok: false, message: 'Canceled.' } });
await openNew();
await useDesign();
await nameIt();
await create();
await pause(250);
await shot('new-canceled', '#new-project-error', { themes: LIGHT, text: 'canceled' });

// The tallest form in the smallest window: the longest failure message, with setup needing a download.
await fresh({ recents: RECENTS, tools: 'download', create: { ok: false, message: NO_PERMISSION } }, SMALLEST);
await openNew();
await useDesign();
await nameIt(LONG_NAME);
await create();
await pause(250);
await shot('new-smallest', '.modal [role="alert"]', { themes: LIGHT, full: true });
await metrics('smallest 1100x700');
// The failure can be retried, so what happens offline stays in view beside it, and the whole form still fits.
if (!(await win.locator('#new-project-tools-note').isVisible())) throw new Error('the offline guidance went with a retryable failure');
const overflow = await win.locator('.modal-body').evaluate((b) => b.scrollHeight - b.clientHeight);
if (overflow > 1) throw new Error(`the tallest form scrolls in the smallest window (${overflow}px over)`);

// ---- Setup progress ----
await fresh({ recents: RECENTS });
await openNew();
await useDesign();
await nameIt();
await create();
await win.waitForSelector('.progress-steps');
await step('files', 'Preparing project files…');
await shot('progress-files', '.progress-steps', { themes: LIGHT, text: 'Preparing' });
await win.locator('.modal').getByRole('button', { name: 'Cancel', exact: true }).click();
await pause(150);
await shot('progress-cancelling', '.modal', { themes: LIGHT, text: 'Canceling' });

await fresh({ recents: RECENTS });
await openNew();
await useDesign();
await nameIt(LONG_NAME);
await create();
await win.waitForSelector('.progress-steps');
// The website tools are set up once the project is open, its preview saying so (#3830): the dialog's last step is the
// switch to it.
await step('preview', 'Opening the project…');
await shot('progress-preview', '.progress-steps', { themes: LIGHT, text: 'Opening your project' });

// DESIGN_CAPTURE_ONLY=new stops after New project and setup, for reviewing those alone.
if (process.env.DESIGN_CAPTURE_ONLY !== 'new') {
  // ---- Trust this project ----
  await fresh({ recents: RECENTS, open: { ok: false, needsTrust: TRUST } });
  await win.locator('.welcome-action', { hasText: 'Open project' }).click();
  await win.waitForSelector('.trust-path');
  await pause(150);
  await shot('trust', '.trust-path', { text: 'harbour-lane-studio' });
  await win.getByRole('button', { name: 'Trust and open' }).click();
  // The dialog stays while the project opens (held by the fixture), saying so in its footer.
  await win
    .locator('.modal .foot-note', { hasText: 'Opening' })
    .waitFor({ timeout: 5000 })
    .catch(async () => {
      const toasts = await win.locator('.toast').allInnerTexts();
      throw new Error(`Trust and open did not hold the dialog on Opening; toasts: ${JSON.stringify(toasts)}`);
    });
  await shot('trust-opening', '.modal', { themes: LIGHT, text: 'Opening' });

  await fresh({ recents: RECENTS, open: { ok: false, needsTrust: TRUST_LONG } });
  await win.locator('.welcome-action', { hasText: 'Open project' }).click();
  await win.waitForSelector('.trust-path');
  await pause(150);
  await shot('trust-long', '.trust-path', { themes: LIGHT, text: 'greater-wellington' });

  // ---- Unpacking a project ZIP file ----
  await fresh({ recents: RECENTS });
  await send('projects:unpacking', {
    name: 'Harbour Lane Studio',
    dir: '/Users/alex/Websites',
    folder: 'harbour-lane-studio',
    done: 112,
    total: 486
  });
  await win.waitForSelector('.modal .unpack-body');
  await pause(150);
  await shot('unpacking', '.modal', { text: 'Unpacking' });
  await win.locator('.modal').getByRole('button', { name: 'Cancel' }).click();
  await pause(150);
  await shot('unpacking-cancelling', '.modal', { themes: LIGHT, text: 'Canceling' });
  await send('projects:unpacking', null);
}

await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`new project capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
