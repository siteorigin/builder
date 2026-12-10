// Design capture harness for Import from URL in Assets (#3283): the dialog empty, with one and with several addresses,
// with addresses that are not web addresses, over the limit, downloading, with each failure tied to its address, a
// download that could not start, the dialog back after some of the images were imported, and a narrow window.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/url-import.mjs
//
// The download goes through the app's own seam, its IPC channel (`project:downloadImages`), answered in the main
// process with what the real downloader says for each address, so nothing is fetched from the web; the pictures that
// arrive are real files, which the ordinary import then reviews and adds. Each capture is verified after it settles;
// a state that did not render throws instead of writing a wrong image. Files are named `{state}--{theme}.png`, cropped
// to the dialog unless they say otherwise.
import { copyFileSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('url import capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'url-import');
mkdirSync(OUT, { recursive: true });
const THEMES = ['light', 'dark'];
const STARTER = resolve('tests/fixtures/sample-photos');

const { WORK } = scratch('url-import');
const { app, win, errors } = await launch(WORK);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const modal = win.locator('.modal');
const dialog = win.getByRole('dialog', { name: 'Import from URL' });
const field = dialog.getByLabel('Image addresses');

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}
/** Capture a state; `check` must be visible in the dialog. `window: true` captures the whole window. */
async function shot(state, check, { themes = THEMES, window = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(4, 4);
    await pause(200);
    const visible = await dialog
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) {
      await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write (see debug-${state}--${theme}.png)`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    if (window) await win.screenshot({ path });
    else await modal.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

// ---- The download seam: answered in the main process, per state ----
await app.evaluate(({ ipcMain }) => {
  ipcMain.removeHandler('project:downloadImages');
  ipcMain.handle('project:downloadImages', (_e, _batch, urls) => {
    const a = globalThis.__urlAnswer;
    if (a.mode === 'busy') return null;
    if (a.mode === 'hang')
      return new Promise((done) => (globalThis.__urlFinish = () => done(urls.map((url) => ({ url, problem: 'Canceled.' })))));
    return new Promise((done) =>
      setTimeout(
        () =>
          done(
            urls.map(
              (url) =>
                a.map[url] ?? {
                  url,
                  problem: `There is no image at this address (${new URL(url).host} answered 404). Check it was copied whole.`
                }
            )
          ),
        300
      )
    );
  });
});
const answer = (a) => app.evaluate((_, v) => void (globalThis.__urlAnswer = v), a);

// Real pictures, as the downloader would leave them.
const DL = join(WORK, 'downloaded');
mkdirSync(DL, { recursive: true });
const arrived = (name, src) => {
  const p = join(DL, name);
  copyFileSync(join(STARTER, src), p);
  return { path: p };
};

// ---- Project ----
// The dialog does not need the preview, so it is not waited for: only the editor and the Assets panel.
const made = await win.evaluate((o) => window.builder.projects.create(o), {
  name: 'Harbour Lane Studio',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: true
});
if (!made.ok) throw new Error(`project creation failed: ${made.message ?? JSON.stringify(made)}`);
await win.waitForSelector('.editor', { timeout: 90000 });
const rail = win.locator('.rail [aria-label="Assets"]');
if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
await pause(500);

async function openDialog() {
  // From the Images head's Add from the web menu (#5205).
  await win.locator('.panel-head').getByRole('button', { name: 'Add from the web' }).click();
  await win.getByRole('menuitem', { name: 'Import from URL…' }).click();
  await field.waitFor();
  await pause(250);
}
async function closeDialog() {
  // The head's Close ends it in every state, a download under way included.
  await dialog.locator('.modal-head').getByRole('button', { name: 'Close' }).click();
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  await pause(200);
}
const submit = () => dialog.locator('.modal-foot .btn-primary').click();

const LONG =
  'https://cdn.harbourlane.studio/wp-content/uploads/2024/03/rooftop-terrace-golden-hour-wide-final-v3.jpg?w=2400&fit=max&auto=format';
const SEVERAL = [
  'https://harbourlane.studio/images/hero-kitchen.jpg',
  'https://harbourlane.studio/images/team-portrait.png',
  LONG,
  'https://images.example.org/studio/logo.svg'
];

// ---- Empty, and as it sits over Assets ----
await openDialog();
await shot('empty', 'textarea');
await shot('empty-window', 'textarea', { themes: ['light'], window: true });

// ---- One address, then several ----
await field.fill('https://harbourlane.studio/images/hero-kitchen.jpg');
await shot('typed-one', 'textarea', { themes: ['light'] });
await field.fill(SEVERAL.join('\n'));
await shot('typed-several', 'textarea');

// ---- Lines that are not web addresses, before anything is sent ----
await field.fill(
  [
    'harbourlane.studio/images/hero-kitchen.jpg',
    'https://harbourlane.studio/images/team-portrait.png',
    'ftp://files.harbourlane.studio/logo.png'
  ].join('\n')
);
await shot('typed-mistakes', 'textarea', { themes: ['light'] });

// ---- Over the limit ----
await field.fill(
  Array.from({ length: 23 }, (_, i) => `https://harbourlane.studio/gallery/photo-${String(i + 1).padStart(2, '0')}.jpg`).join('\n')
);
await shot('over-limit', 'textarea');
await closeDialog();

// ---- Downloading ----
await answer({ mode: 'hang' });
await openDialog();
await field.fill(SEVERAL.join('\n'));
await submit();
await dialog
  .getByText(/Downloading/)
  .first()
  .waitFor();
await shot('downloading', 'textarea');
await closeDialog();
await app.evaluate(() => globalThis.__urlFinish?.());

// ---- One address that failed ----
await answer({ mode: 'answer', map: {} });
await openDialog();
await field.fill('https://harbourlane.studio/images/hero-kitchen.jpg');
await submit();
const failure = dialog.locator('.field-error').first();
await failure.waitFor();
await pause(300);
await shot('failed-one', '.field-error');
await closeDialog();

// ---- Several, each failing for its own reason ----
const FAILING = [
  'https://harbourlane.studio/images/hero-kitchen.jpg',
  'harbourlane.studio/images/team-portrait.png',
  LONG,
  'https://harbourlane.studio/about/',
  'http://192.168.1.20/uploads/logo.png'
];
const failingMap = {
  [FAILING[0]]: {
    url: FAILING[0],
    problem: 'There is no image at this address (harbourlane.studio answered 404). Check it was copied whole.'
  },
  // Written without its scheme, it is sent as https://, and that is the address the answer names.
  ['https://' + FAILING[1]]: {
    url: 'https://' + FAILING[1],
    problem: 'harbourlane.studio did not send the image (it answered 403). Save it from your browser, then add the file.'
  },
  [FAILING[2]]: { url: FAILING[2], problem: 'cdn.harbourlane.studio took too long to send the image. Try again.' },
  [FAILING[3]]: {
    url: FAILING[3],
    problem: 'This address is a web page, not a JPEG, PNG, WebP, GIF, AVIF, SVG or HEIC image. Copy the address of the image itself.'
  },
  [FAILING[4]]: {
    url: FAILING[4],
    problem: 'Images can’t be imported from this computer or the local network. Add the file with Add images, or use a public web address.'
  }
};
await answer({ mode: 'answer', map: failingMap });
await openDialog();
await field.fill(FAILING.join('\n'));
await submit();
await failure.waitFor();
await pause(300);
await shot('failed-several', '.field-error');

// ---- A failure chosen: its line is selected in the field ----
const third = dialog.locator('.url-import-problem').nth(2);
if (await third.count()) {
  await third.click();
  await pause(250);
  await shot('failed-select', 'textarea:focus', { themes: ['light'] });
} else {
  await field.focus();
  await shot('failed-select', '.field-error', { themes: ['light'] });
}

// ---- The same at a narrow window ----
await win.setViewportSize({ width: 720, height: 680 });
await pause(400);
await shot('failed-narrow', '.field-error', { themes: ['light'], window: true });
await win.setViewportSize({ width: 1440, height: 900 });
await pause(300);
await closeDialog();

// ---- The download could not start ----
await answer({ mode: 'busy' });
await openDialog();
await field.fill(SEVERAL.slice(0, 2).join('\n'));
await submit();
await dialog.locator('.url-import-failed, [role="alert"]').first().waitFor();
await pause(300);
await shot('failed-outright', '.url-import-failed, [role="alert"]', { themes: ['light'] });
await closeDialog();

// ---- Some imported: the review adds them, and the dialog comes back with the rest ----
const PARTIAL = [
  'https://harbourlane.studio/images/hero-kitchen.jpg',
  'https://harbourlane.studio/images/reading-nook.jpg',
  'https://harbourlane.studio/images/team-portrait.png',
  'https://harbourlane.studio/about/'
];
await answer({
  mode: 'answer',
  map: {
    [PARTIAL[0]]: { url: PARTIAL[0], ...arrived('hero-kitchen.jpg', 'kitchen.jpg') },
    [PARTIAL[1]]: { url: PARTIAL[1], ...arrived('reading-nook.jpg', 'reading.jpg') },
    [PARTIAL[2]]: {
      url: PARTIAL[2],
      problem: 'harbourlane.studio did not send the image (it answered 403). Save it from your browser, then add the file.'
    },
    [PARTIAL[3]]: {
      url: PARTIAL[3],
      problem: 'This address is a web page, not a JPEG, PNG, WebP, GIF, AVIF, SVG or HEIC image. Copy the address of the image itself.'
    }
  }
});
await openDialog();
await field.fill(PARTIAL.join('\n'));
await submit();
// Ordinary pictures are added without a review; one the importer has a question about is reviewed first.
const add = win.getByTestId('import-review-add');
const back = dialog.locator('.field-error').first();
await Promise.race([add.waitFor({ timeout: 60000 }), back.waitFor({ timeout: 60000 })]);
if (await add.isVisible()) await add.click();
await back.waitFor({ timeout: 60000 });
await pause(600);
await shot('partial-return', '.field-error');
await shot('partial-return-window', '.field-error', { themes: ['light'], window: true });
await closeDialog();

// ---- Verify ----
await app.close();
const pngs = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('debug-'));
const missing = written.filter((p) => !pngs.includes(p.split('/').pop()));
if (missing.length) throw new Error(`missing captures: ${missing.join(', ')}`);
if (errors.length) console.log('page errors:', errors);
console.log(`${written.length} captures in ${OUT}`);
rmSync(WORK, { recursive: true, force: true });
