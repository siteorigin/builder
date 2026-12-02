// Design capture harness for the status bar's right end and its Notes & tasks popover: the bar at rest, with the
// popover open and after it closes (by Escape and by the trigger), and the popover empty, with pinned notes, with notes
// and open and completed tasks, a task being edited and being linked, resolved notes shown, and a note at the
// 280-character limit and past it; plus the whole window at 1180 with the popover open. Notes and tasks go in through
// the popover's own controls, as an author adds them. Drives the real (built) app, light and dark. Opt-in only, never
// part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/notes-tasks.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('notes & tasks capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'notes-tasks');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-notes-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
win.setDefaultTimeout(8000);

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** Regions of the window: the status bar's right end, the popover over the right of the window, or all of it. */
function region(name) {
  const vp = win.viewportSize();
  if (name === 'window') return undefined;
  if (name === 'bar') return { x: vp.width - 720, y: vp.height - 44, width: 720, height: 44 };
  // The popover lines up with its button, some 800px from the right edge at 1440, over the canvas and the Inspector.
  if (name === 'popover') return { x: vp.width - 860, y: 0, width: 860, height: vp.height };
  throw new Error(`unknown region ${name}`);
}

/**
 * Capture a state; `check` must be visible at the moment of capture. `rest` takes focus off whatever has it, so a bar
 * at rest is compared like with like; leave it off to capture the focus the app itself leaves behind.
 */
async function shot(state, check, { themes = BOTH, area = 'popover', rest = false, pointer = null } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    const vp = win.viewportSize();
    if (pointer) await win.mouse.move(pointer.x, pointer.y);
    else await win.mouse.move(24, vp.height - 120);
    if (rest)
      await win.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
    await win.evaluate(() => {
      for (const a of document.getAnimations()) if (a instanceof CSSTransition) a.finish();
    });
    await pause(200);
    const visible = await win.locator(check).first().isVisible().catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: region(area) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const bar = win.locator('.status-bar');
const trigger = bar.locator('.notes-btn');
const popover = win.locator('.notes-popover');
const openNotes = async () => {
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await popover.waitFor();
  await pause(400);
};
const closeByEscape = async () => {
  await win.keyboard.press('Escape');
  await popover.waitFor({ state: 'detached' });
  await pause(300);
};
const note = async (text) => {
  await popover.getByRole('textbox', { name: 'New note' }).fill(text);
  await popover.getByRole('textbox', { name: 'New note' }).press('Enter');
  await win.waitForFunction((t) => [...document.querySelectorAll('.notes-popover .notes-body')].some((n) => n.textContent === t), text);
  await pause(200);
};
const task = async (text) => {
  const field = popover.getByRole('textbox', { name: 'New task' });
  await field.fill(text);
  await field.press('Enter');
  await win.waitForFunction((t) => [...document.querySelectorAll('.notes-popover .task-title')].some((n) => n.value === t), text);
  await pause(200);
};
// Found by its checkbox's name, which follows the saved title rather than what is being typed.
const taskRow = (title) => popover.locator(`[data-task]:has(> .task-check[aria-label$=": ${title}"])`);

// ---- A project from the business starter, as most authors begin ----
await win.evaluate((dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: false }), join(WORK, 'sites'));
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(2500);

// ---- The bar at rest, nothing open ----
await shot('bar-rest', '.status-bar .notes-btn', { area: 'bar', rest: true });

// ---- Empty ----
await openNotes();
await shot('pop-empty', '.notes-popover');
await shot('bar-open-empty', '.status-bar .notes-btn[aria-expanded="true"]', { area: 'bar', themes: LIGHT });

// ---- A few pinned notes ----
await note('Swap the hero photo for the new kitchen shot before launch');
await note('Check the consultation price with Amelia — she mentioned it might go up in March');
await note('Footer phone number is still the sample one');
await shot('pop-notes', '.notes-popover .notes-row');

// ---- Something typed in the note composer, and a note row pointed at (its actions shown) ----
await popover.getByRole('textbox', { name: 'New note' }).fill('Ask about parking');
await shot('pop-note-typed', '.notes-popover .notes-form button[type="submit"]', { themes: LIGHT });
await popover.getByRole('textbox', { name: 'New note' }).fill('');
{
  const row = popover.locator('.notes-row').filter({ hasText: 'Check the consultation price' });
  const box = await row.boundingBox();
  await shot('pop-note-hover', '.notes-popover .notes-row:hover .row-actions', { pointer: { x: box.x + box.width / 2, y: box.y + 10 } });
  // Off the row and out of its tooltip's way before the next state.
  await win.mouse.move(24, 400);
  await pause(400);
}

// ---- Notes plus open and completed tasks, one linked ----
await task('Replace the placeholder privacy policy');
await task('Get final logo files from the client');
await task('Write the About page team bios');
await task('Set up the contact form email');
await task('Pick the brand colours');
// Two done.
for (const t of ['Set up the contact form email', 'Pick the brand colours']) {
  // The box is the store's: it ticks once the change lands and the row moves to Completed.
  await taskRow(t).locator('.task-check').click();
  // Into Completed, folded at first.
  await popover.locator(`.task.done:has(> .task-check[aria-label="Done: ${t}"])`).waitFor({ state: 'attached' });
  await pause(200);
}
// One linked to a page, through the row's own Link menu.
{
  const row = taskRow('Write the About page team bios');
  await row.hover();
  await row.getByRole('button', { name: /Link to a page/ }).click();
  await win.getByRole('menuitem').filter({ hasText: /About/ }).first().click();
  await pause(400);
}
// Completed starts folded; opened, as an author looking back would.
await popover.locator('.tasks-done > summary').click();
await win.mouse.move(24, 400);
await pause(300);
await shot('pop-full', '.notes-popover .task.done');

// ---- Something typed in the task composer ----
await popover.getByRole('textbox', { name: 'New task' }).fill('Order business cards');
await shot('pop-task-typed', '.notes-popover .task-composer .btn', { themes: LIGHT });
await popover.getByRole('textbox', { name: 'New task' }).fill('');

// ---- A task being edited, and one being linked ----
{
  const title = taskRow('Get final logo files from the client').locator('.task-title');
  await title.click();
  // At the end of the title (End only scrolls on macOS).
  await title.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
  await win.keyboard.type(' (SVG + PNG)');
  await pause(200);
  const box = await title.boundingBox();
  await shot('pop-task-edit', '.notes-popover .task-title:focus', { themes: BOTH, pointer: { x: box.x + box.width / 2, y: box.y + box.height / 2 } });
  await title.press('Escape');
  await pause(200);
}
{
  const row = taskRow('Replace the placeholder privacy policy');
  await row.hover();
  const link = row.getByRole('button', { name: /Link to a page/ });
  // Measured first: the open menu takes the rest of the window out of reach, the button with it.
  const box = await link.boundingBox();
  await link.click();
  await win.getByRole('menuitem').first().waitFor();
  await shot('pop-task-link-menu', '[role="menu"]', { themes: LIGHT, area: 'window', pointer: { x: box.x + 8, y: box.y + 8 } });
  await win.keyboard.press('Escape');
  await pause(300);
}

// ---- Resolved notes, shown ----
await popover.locator('.notes-row').filter({ hasText: 'Footer phone number' }).getByRole('checkbox').click();
await popover.locator('.notes-done summary').waitFor();
await pause(300);
await popover.locator('.notes-done summary').click();
await pause(300);
await shot('pop-resolved', '.notes-popover .notes-done[open] .notes-row.resolved');

// ---- The 280-character limit: exactly at it, and past it ----
{
  const at = 'Hero: the photo of the kitchen island needs swapping for the new one Amelia sent on Friday, cropped tighter so the pendant lights sit in the top third, and the caption should name the timber (spotted gum) rather than just saying wood. Also check the alt text matches once it is in.';
  const text280 = (at + ' '.repeat(280)).slice(0, 280).trimEnd().padEnd(280, '.');
  const field = popover.getByRole('textbox', { name: 'New note' });
  await field.fill(text280);
  await pause(200);
  await shot('pop-limit-at', '.notes-popover .notes-count', { themes: LIGHT });
  await field.fill(text280 + ' And one more thing about the footer.');
  await pause(200);
  await shot('pop-limit-over', '.notes-popover .notes-count.over', { themes: BOTH });
  await field.fill('');
}

// ---- The bar while open, and after closing ----
await shot('bar-open', '.status-bar .notes-btn[aria-expanded="true"]', { area: 'bar', themes: LIGHT });
await closeByEscape();
await shot('bar-closed-escape', '.status-bar .notes-btn[aria-expanded="false"]', { area: 'bar' });
await openNotes();
await trigger.click();
await popover.waitFor({ state: 'detached' });
await pause(300);
await shot('bar-closed-click', '.status-bar .notes-btn[aria-expanded="false"]', { area: 'bar', themes: LIGHT });
await shot('bar-counts-rest', '.status-bar .notes-btn', { area: 'bar', rest: true });

// ---- 1180: the whole window with the popover open ----
await win.setViewportSize({ width: 1180, height: 760 });
await pause(1500);
await openNotes();
await shot('w1180-open', '.notes-popover', { area: 'window' });
await closeByEscape();
await shot('w1180-bar', '.status-bar .notes-btn', { area: 'bar', rest: true, themes: LIGHT });

// ---- A task written as a sentence, at rest ----
await win.setViewportSize({ width: 1440, height: 900 });
await pause(1200);
await openNotes();
await task('Rewrite the services intro so it leads with the free consultation and names the three project stages in plain words');
await shot('pop-long-task', '.notes-popover .task-title', { themes: LIGHT });
await closeByEscape();

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`notes & tasks capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
