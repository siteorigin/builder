// Design capture for the sample content a new Business starter shows (#1782): the status bar's count, Project health's
// sample content beside its real warnings, keeping sample content in bulk, and the Export dialog's words for it.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/sample-content.mjs
//
// Drives the real (built) app on a real Business starter and writes `{state}--{theme}.png`. Every capture checks its
// state on screen after it settles and throws rather than writing a wrong image.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerChoosers, createProject, launch, scratch, withTimeout } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('sample content capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// Defaults to a folder under the OS temp folder; set DESIGN_CAPTURE_DIR to keep the images elsewhere.
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'sample-content');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const W = 1440;
const H = 900;
// A real build can take minutes while the machine is busy.
const BUILD_MS = 600000;

const { WORK, cleanup } = scratch('design-sample-content');
const { app, win, errors } = await launch(WORK);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** The part of the window a state is about. */
async function region(area) {
  const vp = win.viewportSize();
  if (area === 'window') return undefined;
  if (area === 'status') {
    const b = await win.locator('.status-bar').boundingBox();
    // The right half, where the count is, at twice the height so it reads at the reviewer's size.
    return {
      x: Math.floor(vp.width / 2),
      y: Math.floor(b.y - b.height - 1),
      width: Math.ceil(vp.width / 2),
      height: Math.ceil(b.height * 2 + 1)
    };
  }
  if (area === 'modal') {
    const b = await win.locator('.modal').first().boundingBox();
    const x = Math.max(0, Math.floor(b.x - 20));
    const y = Math.max(0, Math.floor(b.y - 20));
    return { x, y, width: Math.min(vp.width - x, Math.ceil(b.width + 40)), height: Math.min(vp.height - y, Math.ceil(b.height + 40)) };
  }
  throw new Error(`unknown area ${area}`);
}

/** Capture a state; `check` (and `text`, when given) must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, area = 'window', text = null, keepPointer = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keepPointer) await win.mouse.move(W - 300, 300);
    // The status bar is captured at rest: closing a dialog with Escape leaves keyboard focus on its opener.
    if (area === 'status') await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await pause(200);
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

const openHealth = async () => {
  await win.locator('.status-bar button.problems').click();
  await win.locator('.modal').first().waitFor();
  await pause(400);
};
const closeHealth = async () => {
  await win.keyboard.press('Escape');
  await win.locator('.modal').first().waitFor({ state: 'detached' });
  await pause(250);
};
const scrollTo = async (locator) => {
  await locator.first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await pause(300);
};
/** The sample content in Project health: its own group, or (before it had one) its first row among the warnings. */
const sampleStart = async () => {
  const group = win.locator('.modal [data-group="samples"]');
  return (await group.count()) ? group : win.locator('.modal .health-row', { hasText: /still (shows|says|holds)/ });
};
const skipped = [];
const skip = (state, why) => (skipped.push(state), console.log(`skipped ${state}: ${why}`));

// ---- A brand-new Business starter, untouched ----
const sites = join(WORK, 'sites');
await createProject(win, { name: 'Harbour Lane Studio', parentDir: sites, starter: 'business', sampleImages: true });
await pause(2500);
// The scan has run once the bar asks for a review (#3763: placeholders are never counted there as warnings).
await win.locator('.status-bar button.problems', { hasText: 'Review before publishing' }).waitFor({ timeout: 60000 });
if (await win.locator('.status-bar button.problems .tally.warn').count())
  throw new Error('a brand-new starter opens with warnings in the status bar');
console.log('status bar:', (await win.locator('.status-bar button.problems').innerText()).replace(/\s+/g, ' '));

await shot('sb-starter', '.status-bar button.problems', { area: 'status', text: 'Review before publishing' });

await openHealth();
await shot('health-starter', '.modal .health-summary', { area: 'modal' });
await scrollTo(await sampleStart());
if (await win.locator('.modal [data-group="samples"]').count())
  await shot('health-starter-samples', '.modal [data-group="samples"] h3', { area: 'modal', text: 'Sample content' });
else await shot('health-starter-samples', '.modal .health-row', { area: 'modal', text: /still (shows|says|holds)/ });
// One page's sample content opened, when the group folds it by page.
const firstFold = win.locator('.modal [data-group="samples"] .sample-area-toggle[aria-expanded="false"]').first();
if (await firstFold.count()) {
  await firstFold.click();
  await pause(300);
  await scrollTo(win.locator('.modal [data-group="samples"] .sample-area:has(> .sample-area-body:not([hidden]))'));
  await shot('health-starter-page-open', '.modal [data-group="samples"] .sample-area-body:not([hidden]) .health-row', { area: 'modal' });
  // Leaving to rewrite one item, and coming back: the summary's way to sample content carries on from that item.
  const third = win.locator('.modal [data-group="samples"] .sample-area-body:not([hidden]) .health-row').nth(2);
  await third.locator('.health-actions .btn').first().click();
  await win.locator('.modal').first().waitFor({ state: 'detached' });
  await pause(900);
  await openHealth();
  const resumeChip = win.locator('.modal .health-summary button', { hasText: /Carry on in Sample content|Resume sample content/ });
  await resumeChip.focus();
  await win.keyboard.press('Enter');
  await pause(900);
  await shot('health-resume', '.modal [data-group="samples"] .health-row .btn:focus-visible', {
    area: 'modal',
    themes: LIGHT,
    keepPointer: true
  });
} else skip('health-starter-page-open', 'sample content is not folded by page in this build');
await closeHealth();

// The whole dialog at once, in a window tall enough to hold it, as the review reads top to bottom.
await win.setViewportSize({ width: W, height: 3000 });
await pause(500);
await openHealth();
await shot('health-starter-tall', '.modal .health-summary', { area: 'modal', themes: LIGHT });
await closeHealth();
await win.setViewportSize({ width: W, height: H });
await pause(500);

// ---- The Export dialog, at rest and after a real website export ----
const exportModal = win.getByRole('dialog', { name: 'Publish your website' });
await win.locator('.export-btn').click();
await exportModal.waitFor();
await exportModal.getByRole('tab', { name: 'Export files' }).click();
await pause(400);
await shot('export-rest', '.modal [data-testid="export-health-summary"]', { area: 'modal', themes: LIGHT });
const exportsDir = join(WORK, 'exports');
mkdirSync(exportsDir, { recursive: true });
await answerChoosers(app, [{ dialog: 'open', selection: 'folder', paths: [exportsDir] }]);
await exportModal.getByRole('button', { name: /Website files, ready to upload/ }).click();
const exported = win.locator('.modal .export-result', { hasText: /^Exported/ });
await withTimeout(exported.waitFor({ timeout: BUILD_MS }), BUILD_MS + 5000, 'The website export');
await pause(500);
await shot('export-success', '.modal .export-result', { area: 'modal', themes: LIGHT, text: /^Exported/ });
// The result's sample contact details lead back to their review, open, at its first choice.
const reviewContacts = exportModal.getByRole('button', { name: /Review contact details/ });
if (await reviewContacts.count()) {
  await reviewContacts.focus();
  await win.keyboard.press('Enter');
  await pause(600);
  await shot('export-contacts', '.modal .export-samples-list .btn:focus-visible', { area: 'modal', themes: LIGHT, keepPointer: true });
} else skip('export-contacts', 'the export result has no contact review link in this build');
await exportModal.getByRole('button', { name: 'Close', exact: true }).last().click();
await exportModal.waitFor({ state: 'detached' });
await pause(300);

// ---- The real warnings dealt with: the starter's sample contact details kept on purpose, as an author can (#1633) ----
await openHealth();
const contactRow = win.locator('.modal .health-row[data-item^="contact:"]');
for (let kept = 0; (await contactRow.count()) && kept < 3; kept++) {
  await contactRow.first().getByRole('button', { name: 'Keep it' }).click();
  await pause(250);
}
if (await contactRow.count()) throw new Error('the starter’s sample contact details are still listed after keeping them');
await closeHealth();
await shot('sb-samples-only', '.status-bar button.problems', { area: 'status', text: 'Review before publishing' });
await openHealth();
await shot('health-samples-only', '.modal .health-summary', { area: 'modal' });

// ---- Keeping sample content in bulk: one page's, then all of it ----
// One place's own Keep (the first page's), then the group's Keep all; each leaves its Undo in the dialog's footer.
const keepPage = win.locator('.modal [data-group="samples"] .sample-area-head .sample-keep-place', { hasText: /^Keep/ }).first();
if (await keepPage.count()) {
  await scrollTo(win.locator('.modal [data-group="samples"]'));
  await keepPage.click();
  await win.locator('.modal [data-group="samples"] [data-area^="page:"]').first().waitFor();
  await pause(700);
  await shot('health-kept-page', '.modal .health-receipt', { area: 'modal', themes: LIGHT, text: /^Kept the/ });
  const keepAll = win.locator('.modal [data-group="samples"] .health-group-head button', { hasText: /^Keep all/ }).first();
  if (await keepAll.count()) {
    await keepAll.click();
    await win.locator('.modal [data-group="samples"]').waitFor({ state: 'detached' });
    await pause(600);
    await shot('health-all-kept', '.modal .health-receipt', { area: 'modal', themes: LIGHT, text: /^Kept all/ });
    await closeHealth();
    await shot('sb-all-kept', '.status-bar button.problems', { area: 'status', themes: LIGHT });
  } else {
    skip('health-all-kept', 'no Keep all in this build');
    await closeHealth();
  }
} else {
  skip('health-kept-page', 'no bulk keep in this build');
  skip('health-all-kept', 'no bulk keep in this build');
  await closeHealth();
}

await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(
  `sample content capture: ${written.length} written, ${count} PNGs in ${OUT}${skipped.length ? `; skipped ${skipped.join(', ')}` : ''}`
);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
