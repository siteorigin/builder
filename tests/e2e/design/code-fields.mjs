// Design capture for the fields where an author types or pastes code (#3601): Site settings' Custom code (Head code and
// Custom CSS) in each of its states, the integrations' IDs, the search engine verification codes, the endpoint tester's
// Headers and Body, and the web server's private key. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/code-fields.mjs
//
// Drives the real (built) app with a business project, sets its code through the same project:apply channel the editor
// uses, and writes `{state}--{theme}.png`, each cropped to the fields it is about. Every capture is checked on screen
// after it settles, and a state that did not render throws instead of writing a wrong image.
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, choosePublishDestination, createProject, eventually, launch, scratch, setDeveloperMode } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('code fields capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must name a folder outside the repository');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const { WORK, cleanup } = scratch('design-code-fields');
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 1000 } });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const view = '.site-settings-view';
const groupSel = (g) => `${view} .ssv-group[data-ssv-group="${g}"]:not([hidden])`;
const sectionSel = (id) => `${view} [data-section="${id}"]`;

/** The box around every element `sels` matches (first match each), `pad` pixels out, inside the window. */
async function clipAround(sels, pad = 14) {
  const boxes = [];
  for (const s of sels) {
    const box = await win.locator(s).first().boundingBox();
    if (!box) throw new Error(`no box for ${s}`);
    boxes.push(box);
  }
  const size = win.viewportSize();
  const x = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.x)) - pad));
  const y = Math.max(0, Math.floor(Math.min(...boxes.map((b) => b.y)) - pad));
  const right = Math.min(size.width, Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) + pad));
  const bottom = Math.min(size.height, Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) + pad));
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * Capture `state` per theme, cropped around `frame` (one selector or several). `check` must be visible at the moment of
 * capture. `keepFocus`: the pointer stays put and nothing is blurred, for a focused state.
 */
async function shot(state, check, frame, { themes = BOTH, keepFocus = false, pad } = {}) {
  const frames = Array.isArray(frame) ? frame : [frame];
  await win
    .locator(frames[0])
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await win
    .locator(frames[0])
    .first()
    .evaluate((el) => {
      // Leave a little room above the first element, so its label is never under the bar.
      const scroller = el.closest('.ssv-scroll, .modal-body');
      if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - 40);
    });
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    if (!keepFocus) await win.mouse.move(2, 2);
    await pause(350);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await clipAround(frames, pad) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

const apply = (operations, label) =>
  win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
const mustApply = async (operations, label) => {
  const r = await apply(operations, label);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(700);
};
const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
const choose = async (g) => {
  await win.locator(`.ssg-row[data-group="${g}"]`).click();
  await win.locator(groupSel(g)).waitFor();
  await blur();
  await pause(400);
};
const open = async (id) => {
  const head = win.locator(`${sectionSel(id)} .section-head`).first();
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
  await pause(300);
  await blur();
};

const HEAD = [
  '<link rel="preconnect" href="https://fonts.bunny.net">',
  '<link rel="stylesheet" href="https://fonts.bunny.net/css?family=fraunces:400,600">',
  '<meta name="theme-color" content="#1d3557">'
].join('\n');
const CSS = [
  '/* Harbour Lane: house tweaks */',
  ':root {',
  '  --so-radius: 2px;',
  '}',
  '',
  '.so-btn {',
  '  border-radius: 0;',
  '  letter-spacing: 0.02em;',
  '  text-transform: uppercase;',
  '}',
  '',
  '.so-hero h1 {',
  "  font-family: 'Fraunces', Georgia, serif;",
  '  font-weight: 600;',
  '}',
  '',
  '@media (max-width: 640px) {',
  '  .so-hero h1 { font-size: 2.25rem; }',
  '}'
].join('\n');
// A url() over plain http is refused, with its line and column.
const BAD_CSS = ['.so-hero {', '  color: #1d3557;', '  background: url(http://harbourlane.example/wave.svg) no-repeat;', '}'].join('\n');
const KEY = [
  '-----BEGIN OPENSSH PRIVATE KEY-----',
  'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW',
  'QyNTUxOQAAACDxGq3Vd9mJ0cW2wqkE3m1H0rR8bq7dmYk2fYb8sW3XwAAAAJhR2Qk1Ud',
  'kNQAAAAtzc2gtZWQyNTUxOQAAACDxGq3Vd9mJ0cW2wqkE3m1H0rR8bq7dmYk2fYb8sW3X',
  'wAAAAEA0dJ6vQ2uY8mF1tW4zK9cX3bN7pL5sR2hG6jD8fA1eC/EarZXV32YnRxbbCqQTe',
  'bUfStHxurt2ZiTZ9hvyxbdfAAAAEGhhcmJvdXJAaGFyYm91cmxhbmUBAgMEBQ==',
  '-----END OPENSSH PRIVATE KEY-----'
].join('\n');

try {
  await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
  await pause(800);
  await setDeveloperMode(win, true);
  await win.locator('[data-rail="site"]').first().click();
  await win.locator(view).waitFor();
  await pause(500);

  // ---- Custom code, Developer mode on: empty, then with the site's own code ----
  await choose('code');
  await open('site-code');
  const headField = win.locator('#site-head-code');
  const cssField = win.locator('#site-global-css');
  await shot('custom-code-empty', '#site-global-css', sectionSel('site-code'));
  await mustApply([{ type: 'site.update', headCode: HEAD, globalCss: CSS }], 'Design capture: custom code');
  await eventually(async () => {
    if (!(await cssField.inputValue()).includes('Fraunces')) throw new Error('the CSS is not in its field yet');
  });
  await shot('custom-code-filled', '#site-global-css', sectionSel('site-code'));

  // ---- Focused, the caret in the head code ----
  await headField.click();
  await win.keyboard.press(`${MOD}+ArrowDown`);
  await shot('custom-code-focus', '#site-head-code:focus', sectionSel('site-code'), { themes: LIGHT, keepFocus: true });
  await blur();

  // ---- Refused as typed: the draft stays with its reason, the saved CSS still in use ----
  await cssField.fill(BAD_CSS);
  await blur();
  await win
    .locator(`${sectionSel('site-code')} .field-error`)
    .first()
    .waitFor();
  await shot('custom-code-error', `${sectionSel('site-code')} .field-error`, sectionSel('site-code'));
  await cssField.focus();
  await win.keyboard.press('Escape');
  await blur();
  await eventually(async () => {
    if (!(await cssField.inputValue()).includes('Fraunces')) throw new Error('the saved CSS is not back yet');
  });

  // ---- Near the limit: the count is worth showing ----
  const rule = (i) => `.harbour-card-${i} { margin-block: ${i % 7}px; color: #1d3557; }\n`;
  let long = CSS + '\n';
  for (let i = 0; long.length < 56000; i++) long += rule(i);
  await mustApply([{ type: 'site.update', globalCss: long }], 'Design capture: long CSS');
  await shot('custom-code-near-limit', '#site-global-css', sectionSel('site-code'), { themes: LIGHT });
  await mustApply([{ type: 'site.update', globalCss: CSS }], 'Design capture: custom code');

  // ---- Integrations: one being added, then two added ----
  await win
    .locator(`${sectionSel('site-integrations')} .site-integration`)
    .filter({ hasText: 'Umami' })
    .getByRole('button', { name: /^Add/ })
    .click();
  await win.locator('#integration-umami-new-websiteId').waitFor();
  await blur();
  await shot(
    'integration-adding',
    '#integration-umami-new-websiteId',
    `${sectionSel('site-integrations')} .site-integration:has(#integration-umami-new-websiteId)`
  );
  await win
    .locator(`${sectionSel('site-integrations')} .site-integration-add`)
    .getByRole('button', { name: /^Cancel/ })
    .click();
  await mustApply(
    [{ type: 'site.update', integrations: { googleAnalytics: { measurementId: 'G-7XK2M9QH4D' }, fathom: { siteId: 'HBRLANE' } } }],
    'Design capture: integrations'
  );
  await shot('integrations-added', '#integration-googleAnalytics-measurementId', sectionSel('site-integrations'), { themes: LIGHT });

  // ---- Search engine verification: Google set, Bing empty ----
  await choose('visibility');
  await open('site-verification');
  await mustApply(
    [{ type: 'site.update', verification: { google: 'gH3kQ9rT2vXw7yZ1aB4cD5eF6gH7iJ8kL9mN0pQ1rS2' } }],
    'Design capture: verification'
  );
  await shot('verification', '#site-verification-bing', sectionSel('site-verification'));

  // ---- The endpoint tester, under the real code editor: empty, then a POST with headers and a body ----
  await choose('deployment');
  await open('site-endpoints');
  const panel = win.locator('.ep-panel');
  // New endpoint's form is open by itself while there are none; otherwise it opens from the list's head.
  const newEndpoint = panel.getByRole('button', { name: 'New endpoint' });
  if (await newEndpoint.count()) await newEndpoint.click();
  await panel.getByRole('textbox', { name: 'New endpoint' }).fill('availability');
  await panel.getByRole('combobox', { name: 'Language' }).selectOption('js');
  await panel.getByRole('button', { name: 'Add endpoint' }).click();
  await panel.locator('.ep-editor .cm-content').waitFor();
  await panel.getByRole('combobox', { name: 'Method' }).selectOption('POST');
  await blur();
  await shot('endpoint-tester-empty', '.ep-body-text', ['.ep-editor', '.ep-tester'], { themes: LIGHT });
  await panel.locator('.ep-headers-text').fill('Content-Type: application/json\nAuthorization: Bearer demo-7f3a');
  await panel.locator('.ep-body-text').fill('{\n  "date": "2026-12-08",\n  "service": "consultation",\n  "people": 2\n}');
  await blur();
  await shot('endpoint-tester', '.ep-body-text', ['.ep-editor', '.ep-tester']);

  // ---- Custom code without Developer mode: shown to read, then the note alone once there is none ----
  await setDeveloperMode(win, false);
  await choose('code');
  await open('site-code');
  await shot('custom-code-readonly', '#site-global-css[readonly]', sectionSel('site-code'));
  // Code changes only in Developer mode, so it is cleared with it on.
  await setDeveloperMode(win, true);
  await mustApply([{ type: 'site.update', headCode: '', globalCss: '' }], 'Design capture: no custom code');
  await setDeveloperMode(win, false);
  await choose('code');
  await open('site-code');
  await shot('custom-code-note', `${sectionSel('site-code')} .site-code-note`, sectionSel('site-code'), { themes: LIGHT });

  // ---- The web server's private key ----
  await win.keyboard.press(`${MOD}+e`);
  const dialog = win.getByRole('dialog', { name: 'Publish your website' });
  await dialog.waitFor();
  await choosePublishDestination(dialog, 'Web server');
  const host = dialog.getByTestId('web-server-host');
  await host.waitFor();
  // The panel can still be settling when it first shows: choose SFTP until it is chosen.
  const sftp = host.getByRole('radio', { name: 'SFTP' });
  await eventually(
    async () => {
      if ((await sftp.getAttribute('aria-checked')) !== 'true') await sftp.click();
      if ((await sftp.getAttribute('aria-checked')) !== 'true') throw new Error('SFTP is not chosen yet');
    },
    15000,
    400
  );
  await host.getByLabel('Server', { exact: true }).fill('harbourlane.example');
  await host.getByLabel('User name').fill('harbour');
  await host.getByRole('radio', { name: 'Private key' }).click();
  await blur();
  const signIn = '.modal fieldset.web-server-group:has(textarea.web-server-key)';
  await shot('web-server-key-empty', '.modal textarea.web-server-key', signIn);
  await host.locator('textarea.web-server-key').fill(KEY);
  await blur();
  await shot('web-server-key-filled', '.modal textarea.web-server-key', signIn, { themes: LIGHT });
} catch (error) {
  // What the window showed when a step failed, beside the captures but never counted as one.
  await win.screenshot({ path: join(OUT, 'failure.jpg') }).catch(() => {});
  throw error;
} finally {
  await app.close().catch(() => {});
  cleanup();
}

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`code fields capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
