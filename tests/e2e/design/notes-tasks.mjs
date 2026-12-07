// Design capture harness for Notes & tasks: its button in the toolbar right of Redo and the popover that hangs from it.
// The toolbar at rest, with counts, open and closed again (by Escape and by the button), and at the compact width; the
// Tasks view empty, with lanes (Up next for AI, To do, Done), with nothing lined up, a task being edited and being
// linked, the More menu; the Notes view with pinned notes, a row pointed at, resolved notes shown, and a note past the
// 280-character limit; the hand-off of the lined-up tasks to the AI panel; and the whole window at 1180 with it open.
// Notes and tasks go in through the popover's own controls, as an author adds them. Drives the real (built) app, light
// and dark. Opt-in only, never part of `npm run test:e2e`:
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

/** Regions of the window: the toolbar's right end, the popover below it at the window's right, or all of it. */
function region(name) {
  const vp = win.viewportSize();
  if (name === 'window') return undefined;
  if (name === 'bar') return { x: vp.width - 620, y: 0, width: 620, height: 52 };
  // The popover's right edge lines up with its button, some 230px from the window's right edge.
  if (name === 'popover') return { x: vp.width - 720, y: 0, width: 720, height: Math.min(vp.height, 720) };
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
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: region(area) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const bar = win.locator('.toolbar');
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
const view = async (name) => {
  await popover.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
  await pause(250);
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
const offRows = async () => {
  await win.mouse.move(24, 400);
  await pause(300);
};

// ---- A project from the business starter, as most authors begin ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: false }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(2500);

// ---- The toolbar at rest, nothing open ----
await shot('bar-rest', '.toolbar .notes-btn', { area: 'bar', rest: true });

// ---- Empty: Tasks first ----
await openNotes();
await shot('pop-empty', '.notes-popover [data-task-composer]');
await shot('bar-open-empty', '.toolbar .notes-btn[aria-expanded="true"]', { area: 'bar', themes: LIGHT });
await view('Notes');
await shot('pop-notes-empty', '.notes-popover .notes-empty', { themes: LIGHT });

// ---- A few pinned notes ----
await note('Swap the hero photo for the new kitchen shot before launch');
await note('Check the consultation price with Amelia — she mentioned it might go up in March');
await note('Footer phone number is still the sample one');
await shot('pop-notes', '.notes-popover .notes-row');

// ---- Something typed in the note composer, and a note row pointed at (its actions shown) ----
await popover.getByRole('textbox', { name: 'New note' }).fill('Ask about parking');
await shot('pop-note-typed', '.notes-popover .notes-composer button[type="submit"]', { themes: LIGHT });
await popover.getByRole('textbox', { name: 'New note' }).fill('');
{
  const row = popover.locator('.notes-row').filter({ hasText: 'Check the consultation price' });
  const box = await row.boundingBox();
  await shot('pop-note-hover', '.notes-popover .notes-row:hover .row-actions', { pointer: { x: box.x + box.width / 2, y: box.y + 10 } });
  await row.getByRole('button', { name: /^Note actions/ }).click();
  await win.getByRole('menuitem').first().waitFor();
  await shot('pop-note-menu', '[role="menu"]', { themes: LIGHT, area: 'window', pointer: { x: box.x + box.width - 40, y: box.y + 12 } });
  await win.keyboard.press('Escape');
  await offRows();
}

// ---- Tasks: a few to do, nothing lined up yet ----
await view('Tasks');
await task('Replace the placeholder privacy policy');
await task('Get final logo files from the client');
await task('Write the About page team bios');
await task('Set up the contact form email');
await task('Pick the brand colours');
await offRows();
await pause(1000); // the newest row's arrival wash settles
await shot('pop-queue-empty', '.notes-popover .lane-empty', { themes: LIGHT });

// Two done.
for (const t of ['Set up the contact form email', 'Pick the brand colours']) {
  await taskRow(t).locator('.task-check').click();
  await popover.locator(`.task.done:has(> .task-check[aria-label="Done: ${t}"])`).waitFor({ state: 'attached' });
  await pause(200);
}
// One linked to a page, through the row's More menu.
{
  const row = taskRow('Write the About page team bios');
  await row.hover();
  await row.getByRole('button', { name: /^Task actions/ }).click();
  await win.getByRole('menuitem', { name: /Link to/ }).click();
  await win.getByRole('menuitem').filter({ hasText: /About/ }).first().click();
  await pause(400);
}
// Two lined up for the AI, the bios first.
for (const t of ['Write the About page team bios', 'Replace the placeholder privacy policy']) {
  const row = taskRow(t);
  await row.hover();
  await row.getByRole('button', { name: /^Line up for AI/ }).click();
  await popover
    .locator('.task.queued')
    .filter({ has: win.locator(`.task-check[aria-label$=": ${t}"]`) })
    .waitFor();
  await pause(250);
}
// Done starts folded; opened, as an author looking back would.
await popover.locator('.tasks-done > summary').click();
await offRows();
await pause(1000);
await shot('pop-full', '.notes-popover .task.done');

// ---- A queued row pointed at, and the More menu ----
{
  const row = taskRow('Get final logo files from the client');
  const box = await row.boundingBox();
  await shot('pop-task-hover', '.notes-popover .task:hover .task-queue', {
    themes: LIGHT,
    pointer: { x: box.x + box.width / 2, y: box.y + 10 }
  });
  await row.getByRole('button', { name: /^Task actions/ }).click();
  await win.getByRole('menuitem').first().waitFor();
  await shot('pop-task-menu', '[role="menu"]', { themes: LIGHT, area: 'window', pointer: { x: box.x + box.width - 14, y: box.y + 14 } });
  await win.keyboard.press('Escape');
  await pause(300);
}

// ---- A To do task picked up by its grip, mid-drag towards Up next for AI (then put back with Escape) ----
{
  const row = taskRow('Get final logo files from the client');
  await row.hover();
  const grip = row.locator('.task-grip');
  const g = await grip.boundingBox();
  await win.mouse.move(g.x + g.width / 2, g.y + 8);
  await win.mouse.down();
  await win.mouse.move(g.x + g.width / 2, g.y - 20, { steps: 4 });
  await win.mouse.move(g.x + g.width / 2, g.y - 112, { steps: 8 });
  await popover.locator('.task.dragging').waitFor();
  await shot('pop-task-drag', '.notes-popover .task.dragging', { themes: BOTH, pointer: { x: g.x + g.width / 2, y: g.y - 112 } });
  await win.keyboard.press('Escape');
  await win.mouse.up();
  await pause(300);
}

// ---- The list's own options, and the list narrowed to the page in view ----
{
  const more = popover.getByRole('button', { name: 'Task list options' });
  const box = await more.boundingBox();
  await more.click();
  await win.getByRole('menuitem').first().waitFor();
  await shot('pop-task-list-menu', '[role="menu"]', { themes: LIGHT, area: 'window', pointer: { x: box.x + 8, y: box.y + 8 } });
  await win.getByRole('menuitemcheckbox', { name: /^Only tasks for/ }).click();
  await pause(300);
  await offRows();
  await shot('pop-task-filter', '.notes-popover .notes-foot-note.filtering', { themes: BOTH });
  await popover.getByRole('button', { name: 'Show all' }).click();
  await pause(300);
}

// ---- Something typed in the task composer, lined up for the AI ----
await popover.getByRole('textbox', { name: 'New task' }).fill('Order business cards');
await popover.getByRole('button', { name: 'For AI', exact: true }).click();
await shot('pop-task-typed', '.notes-popover .notes-composer .btn', { themes: BOTH });
// With a link chosen too: the whole composer foot in use.
await popover.getByRole('button', { name: /^Link the new task/ }).click();
await win.getByRole('menuitem').filter({ hasText: /About/ }).first().click();
await pause(300);
await popover.getByRole('textbox', { name: 'New task' }).focus();
await shot('pop-task-compose-link', '.notes-popover .composer-chip.set', { themes: BOTH });
await popover.getByRole('button', { name: /^Remove the new task/ }).click();
await popover.getByRole('button', { name: 'For AI', exact: true }).click();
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
  await shot('pop-task-edit', '.notes-popover .task-title:focus', {
    themes: BOTH,
    pointer: { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  });
  await title.press('Escape');
  await pause(200);
}
{
  const row = taskRow('Get final logo files from the client');
  await row.hover();
  const more = row.getByRole('button', { name: /^Task actions/ });
  const box = await more.boundingBox();
  await more.click();
  await win.getByRole('menuitem', { name: /Link to/ }).click();
  await win.getByRole('menuitem').first().waitFor();
  await pause(200);
  await shot('pop-task-link-menu', '[role="menu"]', { themes: LIGHT, area: 'window', pointer: { x: box.x + 8, y: box.y + 8 } });
  // The site's settings, one level down.
  await win.getByRole('menuitem', { name: /^Site settings/ }).click();
  await win.getByRole('menuitem', { name: 'Back' }).waitFor();
  await pause(200);
  await shot('pop-task-link-site', '[role="menu"]', { themes: LIGHT, area: 'window', pointer: { x: box.x + 8, y: box.y + 8 } });
  await win.keyboard.press('Escape');
  await pause(300);
}

// ---- Resolved notes, shown ----
await view('Notes');
await popover
  .locator('.notes-row')
  .filter({ hasText: 'Footer phone number' })
  .getByRole('button', { name: /^Resolve:/ })
  .click();
await popover.locator('.notes-fold summary').waitFor();
await pause(300);
await popover.locator('.notes-fold summary').click();
await offRows();
await shot('pop-resolved', '.notes-popover .notes-fold[open] .notes-row.resolved');

// ---- The 280-character limit: exactly at it, and past it ----
{
  const at =
    'Hero: the photo of the kitchen island needs swapping for the new one Amelia sent on Friday, cropped tighter so the pendant lights sit in the top third, and the caption should name the timber (spotted gum) rather than just saying wood. Also check the alt text matches once it is in.';
  const text280 = (at + ' '.repeat(280)).slice(0, 280).trimEnd().padEnd(280, '.');
  const field = popover.getByRole('textbox', { name: 'New note' });
  await field.fill(text280);
  await pause(200);
  await shot('pop-limit-at', '.notes-popover .notes-composer-count', { themes: LIGHT });
  await field.fill(text280 + ' And one more thing about the footer.');
  await pause(200);
  await shot('pop-limit-over', '.notes-popover .notes-composer-count.over', { themes: BOTH });
  await field.fill('');
}

// ---- The toolbar while open, and after closing ----
await view('Tasks');
await shot('bar-open', '.toolbar .notes-btn[aria-expanded="true"]', { area: 'bar', themes: LIGHT });
await closeByEscape();
await shot('bar-closed-escape', '.toolbar .notes-btn[aria-expanded="false"]', { area: 'bar' });
await openNotes();
await trigger.click();
await popover.waitFor({ state: 'detached' });
await pause(300);
await shot('bar-closed-click', '.toolbar .notes-btn[aria-expanded="false"]', { area: 'bar', themes: LIGHT });
await shot('bar-counts-rest', '.toolbar .notes-btn', { area: 'bar', rest: true });

// ---- 1180: the whole window with the popover open, and the compact toolbar at 1080 ----
await win.setViewportSize({ width: 1180, height: 760 });
await pause(1500);
await openNotes();
await shot('w1180-open', '.notes-popover', { area: 'window' });
await closeByEscape();
await shot('w1180-bar', '.toolbar .notes-btn', { area: 'bar', rest: true, themes: LIGHT });
await win.setViewportSize({ width: 1080, height: 760 });
await pause(1500);
await shot('w1080-bar', '.toolbar .notes-btn', { area: 'window', rest: true, themes: LIGHT });

// ---- A task written as a sentence, at rest ----
await win.setViewportSize({ width: 1440, height: 900 });
await pause(1200);
await openNotes();
await task('Rewrite the services intro so it leads with the free consultation and names the three project stages in plain words');
await offRows();
await shot('pop-long-task', '.notes-popover .task-title', { themes: LIGHT });

// ---- Work on with AI: the lined-up tasks in the AI panel's message box, never sent ----
await popover.getByRole('button', { name: /^Work on \d+ with AI/ }).click();
await popover.waitFor({ state: 'detached' });
await pause(1500);
await shot('ai-handoff', '.chat textarea, .chat [contenteditable="true"], [aria-label="Message"]', { themes: LIGHT, area: 'window' });

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`notes & tasks capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
