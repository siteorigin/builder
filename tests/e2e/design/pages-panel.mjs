// Design capture for the Pages panel (the left sidebar's Pages tab). Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_CAPTURE_SCALE=2] node tests/e2e/design/pages-panel.mjs
//
// Drives the real (built) app and writes `{state}--{theme}.png`. Panel states are cropped to the rail and
// sidebar so the rows are legible; `context` is the whole window. Every capture checks its state on
// screen after it settles and throws rather than writing a wrong image.
import { _electron as electron } from 'playwright';
import { MOD } from '../harness.mjs';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('pages panel capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// Defaults to a folder under the OS temp folder; set DESIGN_CAPTURE_DIR to keep the images elsewhere.
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'pages-panel');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-pages-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

// DESIGN_CAPTURE_SCALE=2 renders at Retina density, so fine strokes (guides, glyph tiles) read as they do on a Mac.
const SCALE = Number(process.env.DESIGN_CAPTURE_SCALE) || 1;
const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.welcome');
// Playwright's own screenshots stay at 1x, so a scaled capture sets the density and takes the picture through CDP.
const cdp = SCALE !== 1 ? await win.context().newCDPSession(win) : null;
if (cdp) await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: SCALE, mobile: false });
// The window's height: 900, or shorter for a state that checks a laptop's screen (setHeight).
let height = 900;
async function setHeight(h) {
  height = h;
  await win.setViewportSize({ width: 1440, height: h });
  if (cdp) await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: h, deviceScaleFactor: SCALE, mobile: false });
  await win.waitForTimeout(400);
}
async function screenshot(path, clip) {
  if (!cdp) return win.screenshot({ path, ...(clip ? { clip } : {}) });
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip: { ...(clip ?? { x: 0, y: 0, width: 1440, height }), scale: 1 }
  });
  writeFileSync(path, Buffer.from(data, 'base64'));
}
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const panel = win.locator('.side-panel-view:not([hidden])');
const addInput = () => win.locator('.side-panel input.inline-edit');
const row = (title) => panel.locator('[data-page]', { hasText: title }).first();

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** The rail and sidebar, plus a strip of canvas so the panel's edge reads. */
async function panelClip() {
  const box = await win.locator('.side-panel').boundingBox();
  let right = box.x + box.width + 16;
  // An open menu, or a focused row's peek card beside the sidebar, extends past it; widen the crop so it is captured whole.
  for (const sel of ['.menu', '.list-peek']) {
    const pop = win.locator(sel).first();
    if (await pop.isVisible().catch(() => false))
      right = Math.max(right, ((await pop.boundingBox())?.x ?? 0) + ((await pop.boundingBox())?.width ?? 0) + 12);
  }
  return { x: 0, y: 0, width: Math.ceil(right), height };
}

/**
 * Capture a state; `check` must be visible at the moment of capture. `hover` is re-hovered after each theme
 * switch; `keepPointer` leaves the mouse where the state put it (menus); otherwise it is parked on the canvas.
 */
// DESIGN_CAPTURE_ONLY=<regex> writes just the states it matches (`^add`), still driving the whole run to reach them.
const ONLY = process.env.DESIGN_CAPTURE_ONLY ? new RegExp(process.env.DESIGN_CAPTURE_ONLY) : null;
async function shot(state, check, themes = BOTH, { full = false, keepPointer = false, hover = null } = {}) {
  if (ONLY && !ONLY.test(state)) return;
  for (const theme of themes) {
    await setTheme(theme);
    if (hover) await hover.hover();
    else if (!keepPointer) await win.mouse.move(900, 880);
    await pause(150);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await screenshot(path, full ? null : await panelClip());
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}
const apply = (operations, label) =>
  win.evaluate(({ operations, label }) => window.builder.project.apply({ operations }, { label }), { operations, label });

// ---- Project: the business starter, opened on Home with nothing selected ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1500);
if ((await win.locator('.rail [aria-label="Pages"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail [aria-label="Pages"]').click();
await pause(300);

// Rest: Home is the current page and the inspector shows the page itself.
await shot('rest', '[data-page][aria-selected="true"]');

// The page itself selected (Page settings from its menu): the current row takes its ring as well as its tile and fill.
await row('Home').click({ button: 'right' });
await pause(300);
await win.getByRole('menuitem', { name: 'Page settings' }).click();
await pause(600);
await shot('page-selected', '.editor:not(.page-quiet) [data-page][aria-selected="true"]', BOTH);

// Editing on another page: About is current and something on the canvas is selected (the usual state).
await row('About').click();
await frame.locator('h1').first().waitFor({ timeout: 30000 });
await pause(900);
await frame.locator('h1').first().click();
await pause(600);
await shot('current-editing', '[data-page][aria-selected="true"]', LIGHT);

// Hover on a row that is not current: its actions show.
await shot('hover', '[data-page]:hover', LIGHT, { hover: row('Contact') });

// Keyboard: arrow from the current row, so focus is visible on a row.
await row('About').click();
await pause(400);
await win.keyboard.press('ArrowDown');
await pause(700);
await shot('keyboard-focus', '[data-page]:focus-visible', BOTH);

// A page's options menu from its … button.
await row('About').click();
await pause(500);
await row('Contact').hover();
await row('Contact').locator('button[aria-haspopup="menu"]').click();
await pause(300);
await shot('menu', '.menu', BOTH, { keepPointer: true });
await win.keyboard.press('Escape');
await pause(200);

// The home page's context menu (right-click).
await row('Home').click({ button: 'right' });
await pause(300);
await shot('menu-home', '.menu', LIGHT, { keepPointer: true });
await win.keyboard.press('Escape');
await pause(200);

// Inline rename (F2 on a row).
await row('About').click();
await pause(400);
await row('About').press('F2');
await pause(300);
await shot('rename', '.side-panel input.pages-rename:focus', LIGHT);
await win.keyboard.press('Escape');
await pause(300);
if (await win.locator('.side-panel input.pages-rename').count()) throw new Error('rename field still open after Escape');

// Adding a page inline, with a typed title.
await panel
  .getByRole('button', { name: /Add page/ })
  .last()
  .click();
await pause(300);
// Just opened, before a title: what the form says it will make while there is nothing to make yet.
await shot('add-empty', '.side-panel input.inline-edit', LIGHT);
await win.keyboard.type('Our services & pricing');
await pause(300);
await shot('add', '.side-panel input.inline-edit', BOTH);
// A starter of several sections, so its picture is a stack of them.
await win.locator('#pages-add-starter').selectOption({ label: 'Services' });
await pause(900);
await shot('add-starter', '.side-panel input.inline-edit', LIGHT);
await win.locator('#pages-add-starter').selectOption({ label: 'Page introduction' });
await pause(300);
await addInput().focus();
// A title whose address is already taken: the preview shows the address the page will really get.
await win.keyboard.press(`${MOD}+A`);
await win.keyboard.type('About');
await pause(300);
await shot('add-taken', '.side-panel input.inline-edit', LIGHT);
// The same on a laptop's shorter window, Get started open below: the form's actions must stay in reach.
if (!ONLY || ONLY.test('add-short')) {
  await setHeight(720);
  await shot('add-short', '.pages-add-actions .btn-primary', LIGHT);
  // From the keyboard: Tab from the title through Inside, Starts with and Start as draft to the header menu's box, which
  // scrolls clear of the actions held at the bottom.
  for (let i = 0; i < 4; i++) await win.keyboard.press('Tab');
  await pause(300);
  await shot('add-short-focus', '.pages-add-menus input:focus-visible', LIGHT, { keepPointer: true });
  // Back to the title from there with the header's Edit title: the form scrolls to its top so the title shows.
  await win.locator('.pages-head-add').click();
  await pause(400);
  await shot('add-short-return', '.side-panel input.inline-edit:focus', LIGHT);
  await setHeight(900);
}
await win.keyboard.press('Escape');
await pause(300);

// Drag in progress: the drop indicator between two rows.
{
  const dt = await win.evaluateHandle(() => new DataTransfer());
  await row('About').dispatchEvent('dragstart', { dataTransfer: dt });
  const target = await row('Contact').boundingBox();
  await row('Contact').dispatchEvent('dragover', { dataTransfer: dt, clientX: target.x + 40, clientY: target.y + target.height - 4 });
  await pause(200);
  await shot('drag', '.side-panel .drop-before, .side-panel .drop-after', LIGHT);
  await row('Contact').dispatchEvent('dragleave', { dataTransfer: dt });
  await row('About').dispatchEvent('dragend', { dataTransfer: dt });
  await win.evaluate(() => document.dispatchEvent(new Event('dragend')));
  await pause(200);
}

// A long site, built the way an owner builds one: sections with their pages under them, drafts, legal pages at the
// end, and one page whose section is elsewhere in the order.
{
  const outline = [
    ['Our team', '/about/team/'],
    ['Careers', '/about/careers/', { draft: true }],
    ['Services', '/services/'],
    ['Residential interior design & renovation', '/services/residential-interior-design/'],
    ['Commercial fit-outs', '/services/commercial/'],
    ['Colour consultations', '/services/colour/'],
    ['Portfolio', '/portfolio/'],
    ['Kōwhai Street apartment', '/portfolio/kowhai-street-apartment/'],
    ['Harbourside café refit', '/portfolio/harbourside-cafe/'],
    ['Journal', '/journal/'],
    ['Choosing paint for a north-facing room', '/journal/north-facing-paint/'],
    ['We’re opening a Wellington studio', '/journal/wellington-studio/', { draft: true }]
  ];
  const tail = [
    ['Frequently asked questions', '/faq/'],
    ['Privacy policy', '/privacy/'],
    ['Terms of service', '/terms/'],
    ['Gift vouchers', '/services/gift-vouchers/']
  ];
  const create = async (title, route, opts = {}, afterPageId) => {
    const op = { type: 'page.create', title, route, layoutId: 'intro', ...(afterPageId ? { afterPageId } : {}) };
    const r = await apply([op], `Add ${title}`);
    if (!r?.ok) throw new Error(`could not add page ${title}: ${JSON.stringify(r?.error)}`);
    const id = r.results?.[0]?.pageId;
    if (opts.draft) {
      const d = await apply([{ type: 'page.update', pageId: id, draft: true }], `Draft ${title}`);
      if (!d?.ok) throw new Error(`could not make ${title} a draft: ${JSON.stringify(d?.error)}`);
    }
    return id;
  };
  let after = await win.locator('.side-panel [data-page]', { hasText: 'About' }).first().getAttribute('data-page');
  for (const [title, route, opts] of outline) after = await create(title, route, opts, after);
  for (const [title, route, opts] of tail) await create(title, route, opts);
  await pause(800);
  await row('Kōwhai Street apartment').click();
  await pause(1200);
  await frame
    .locator('h1')
    .first()
    .click()
    .catch(() => {});
  await pause(500);
  await row('Kōwhai Street apartment').scrollIntoViewIfNeeded();
  await shot('many', '[data-page]:has-text("Terms of service")', BOTH);
  await shot('context', '.editor', LIGHT, { full: true });

  // Keyboard focus on a row whose title is cut short: its whole title and address show in a card under it.
  await row('Kōwhai Street apartment').focus();
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('ArrowUp');
  await pause(300);
  await shot('peek', '.list-peek', LIGHT, { keepPointer: true });
  await win.keyboard.press('Escape');
  await pause(200);
  if (await win.locator('.list-peek').count()) throw new Error('Escape did not hide the peek card');

  // A draft page's options: Publish instead of Keep as draft, no Make home page.
  await row('Careers').scrollIntoViewIfNeeded();
  await row('Careers').click({ button: 'right' });
  await pause(300);
  await shot('menu-draft', '.menu', LIGHT, { keepPointer: true });
  await win.keyboard.press('Escape');
  await pause(200);

  // A section page's options: it moves with its pages, within the top-level order.
  await row('Services').scrollIntoViewIfNeeded();
  await row('Services').click({ button: 'right' });
  await pause(300);
  await shot('menu-section', '.menu', LIGHT, { keepPointer: true });
  await win.keyboard.press('Escape');
  await pause(200);

  // A page listed away from its section: its menu offers to put it back under that section.
  await row('Gift vouchers').scrollIntoViewIfNeeded();
  await row('Gift vouchers').click({ button: 'right' });
  await pause(300);
  await shot('menu-away', '.menu', LIGHT, { keepPointer: true });
  await win.keyboard.press('Escape');
  await pause(200);

  // The end of the long list, scrolled to the bottom.
  await row('Gift vouchers').scrollIntoViewIfNeeded();
  await pause(200);
  await shot('many-end', '[data-page]:has-text("Gift vouchers")', LIGHT);

  // Finding a page on a long site: words anywhere in the title or address, accents ignored.
  const find = panel.locator('.pages-find input');
  await find.click();
  await win.keyboard.type('kowhai');
  await pause(300);
  await shot('find', '.pages-list mark', LIGHT);
  await find.fill('gallery');
  await pause(300);
  await shot('find-none', '.pages-empty', LIGHT);
  await win.keyboard.press('Escape');
  await pause(200);
  if (await find.inputValue()) throw new Error('Escape did not clear the find field');

  // Adding a page inside a section, from the section page's menu.
  await row('Services').scrollIntoViewIfNeeded();
  await row('Services').click({ button: 'right' });
  await win.getByRole('menuitem', { name: 'Add page inside' }).click();
  await pause(300);
  await win.keyboard.type('Kitchen design');
  await pause(300);
  await shot('add-inside', '#pages-add-inside', BOTH);
  await win.keyboard.press('Escape');
  await pause(300);

  // The same site at the narrowest sidebar (200px): the resizer dragged 60px to the left, then back.
  const handle = win.locator('.seam.left .resizer');
  const resize = async (dx) => {
    const b = await handle.boundingBox();
    await win.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await win.mouse.down();
    await win.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2, { steps: 6 });
    await win.mouse.up();
    await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await pause(300);
  };
  if (!(await handle.boundingBox())) throw new Error('no sidebar resizer for the narrow capture');
  await resize(-60);
  await row('Kōwhai Street apartment').scrollIntoViewIfNeeded();
  await shot('many-narrow', '[data-page]:has-text("Kōwhai Street apartment")', LIGHT);
  await resize(60);
}

// Delete confirmation for a page other links point to.
await row('Contact').scrollIntoViewIfNeeded();
await row('Contact').click({ button: 'right' });
await win.getByRole('menuitem', { name: /Delete/ }).click();
await pause(400);
await shot('delete', '.modal', LIGHT, { full: true });
await win.keyboard.press('Escape');
await pause(300);

// The minimum: a blank site with a single page.
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Blank', parentDir: dir, starter: 'blank', sampleImages: false }),
  sites
);
await win.waitForSelector('.editor');
await pause(2500);
if ((await win.locator('.rail [aria-label="Pages"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail [aria-label="Pages"]').click();
await pause(300);
await shot('single', '[data-page]', LIGHT);

// A small site with one section: About and the three pages under it, with About open (the usual nested outline).
{
  let after = await win.locator('.side-panel [data-page]').first().getAttribute('data-page');
  for (const [title, route] of [
    ['About', '/about/'],
    ['Hannah Wells', '/about/hannah-wells/'],
    ['Marcus Lee', '/about/marcus-lee/'],
    ['Sofia Alvarez', '/about/sofia-alvarez/'],
    ['Contact', '/contact/']
  ]) {
    const r = await apply([{ type: 'page.create', title, route, layoutId: 'intro', afterPageId: after }], `Add ${title}`);
    if (!r?.ok) throw new Error(`could not add page ${title}: ${JSON.stringify(r?.error)}`);
    after = r.results?.[0]?.pageId;
  }
  await pause(600);
  await row('About').click();
  await frame.locator('h1').first().waitFor({ timeout: 30000 });
  await pause(900);
  // Something on the canvas selected, so the page row shows as it usually does while editing.
  await frame
    .locator('h1')
    .first()
    .click({ force: true, timeout: 5000 })
    .catch(() => {});
  await pause(600);
  await shot('nested', '[data-page][aria-selected="true"]:has-text("About")', BOTH);
  await shot('nested-hover', '[data-page]:hover', LIGHT, { hover: row('Marcus Lee') });
  // A subpage open: the section's row is its parent, the open page sits under it.
  await row('Marcus Lee').click();
  await pause(900);
  await frame
    .locator('h1')
    .first()
    .click({ force: true, timeout: 5000 })
    .catch(() => {});
  await pause(500);
  await shot('nested-child', '[data-page][aria-selected="true"]:has-text("Marcus Lee")', BOTH);
  // The section folded away, with the open page inside it.
  await row('About').locator('.page-fold').click();
  await pause(400);
  await shot('nested-folded', '.page-fold[aria-expanded="false"]', LIGHT);
  await row('About').locator('.page-fold').click();
  await pause(300);

  // Finding among nested pages: a subpage by its name, then a section by its name (its pages match by address).
  const find = panel.locator('.pages-find input');
  await find.click();
  await win.keyboard.type('marcus');
  await pause(300);
  await shot('nested-find', '.pages-list mark', LIGHT);
  await find.fill('about');
  await pause(300);
  await shot('nested-find-section', '.pages-list mark', LIGHT);
  await win.keyboard.press('Escape');
  await pause(200);
}

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`pages panel capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
