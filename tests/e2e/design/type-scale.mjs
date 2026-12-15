// Design capture for Site styles → Text: choosing a type scale while the page shows on the canvas (#5907). Opt-in only,
// never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/type-scale.mjs
//
// Drives the real (built) app with a populated business project at a laptop's window (1100 × 700) and a wide one
// (1440 × 900), on its home page (a short masthead) and on a journal page with a long title and several paragraphs. It
// works the controls the way an owner does and writes `{state}--{theme}.png`: the whole window where the canvas is part
// of the comparison, the dock alone where only the panel is. Every capture is checked on screen after it settles, and a
// state that did not render throws instead of writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showStylesSection } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('type scale capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'type-scale');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-type-')));
const PANEL = '#dock-panel-styles';
/** The Text tab's own panel, which scrolls: every tab's stays mounted. */
const SCROLLER = `${PANEL} #site-styles-panel-tok-text`;
const SCALE = `${PANEL} .ss-scale`;
/** Where the scale starts: its row, which stays at the top of the pane, or the block itself where there is none. */
const SCALE_TOP = `${PANEL} :is(.ss-scale-head, .ss-scale)`;
const LAPTOP = { width: 1100, height: 700 };
const WIDE = { width: 1440, height: 900 };

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const cdp = await win.context().newCDPSession(win);
const size = async ({ width, height }) => {
  await win.setViewportSize({ width, height });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
  await win.waitForTimeout(700);
};
await size(WIDE);
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const setTheme = async (theme) => {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
};

/** Scroll the panel so `sel` sits `offset` pixels below its top edge. */
const scrollToEl = async (sel, offset = 8) => {
  // The scale's row sits at the top of the Text pane (and stays there): its start is the pane's.
  if (sel === SCALE_TOP && (await win.locator(`${PANEL} .ss-scale-head`).count()))
    return win.evaluate((scr) => (document.querySelector(scr).scrollTop = 0), SCROLLER);
  const top = await win.evaluate(
    ([s, scr, o]) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`nothing matches ${s}`);
      const box = document.querySelector(scr);
      return el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o;
    },
    [sel, SCROLLER, offset]
  );
  await win.evaluate(([scr, t]) => (document.querySelector(scr).scrollTop = t), [SCROLLER, top]);
};

const write = async (state, theme, whole) => {
  const path = join(OUT, `${state}--${theme}.png`);
  const b = whole
    ? { x: 0, y: 0, ...(await win.evaluate(() => ({ width: innerWidth, height: innerHeight }))) }
    : await win.locator('.dock').boundingBox();
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: b.x, y: b.y, width: b.width, height: b.height, scale: 1 }
  });
  writeFileSync(path, Buffer.from(data, 'base64'));
  written.push(path);
  console.log('wrote', path);
};

/** Capture per theme, scrolled to `at`, once `check` is on screen. `keepMouse` leaves the pointer where it is. */
async function shot(state, check, { themes = ['light'], at = SCALE_TOP, offset, whole = false, keepMouse = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (at) await scrollToEl(at, offset);
    if (!keepMouse) await win.mouse.move(2, 450);
    await pause(350);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    await write(state, theme, whole);
  }
  await setTheme('light');
}

const apply = async (operations, label) => {
  const r = await win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(700);
  return r.results ?? [];
};
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
/** The scale option named `name`, by its accessible name. */
const option = (name) => win.locator(SCALE).getByRole('radio', { name, exact: true }).first();
const openFold = async () => {
  const toggle = win.locator(`${PANEL} [data-testid="ss-scale-fold"]`);
  if (!(await toggle.count())) return;
  // A native fold (details) or a button that says whether it is open.
  const open = await toggle.evaluate((el) => (el.tagName === 'DETAILS' ? el.open : el.getAttribute('aria-expanded') === 'true'));
  if (!open) await ((await toggle.evaluate((el) => el.tagName === 'DETAILS')) ? toggle.locator('summary') : toggle).click();
  await pause(400);
};
const canvasWidth = async (name) => {
  await win.getByRole('radio', { name, exact: true }).first().click();
  await pause(1200);
};
const openPageNamed = async (title) => {
  const rail = win.locator('.rail [aria-label="Pages"]');
  if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
  await pause(400);
  await win.locator('.pages-list [data-page]').filter({ hasText: title }).first().click();
  await frame.locator('h1').first().waitFor({ timeout: 60000 });
  await pause(1500);
  await openFold();
};

// ---- A populated business site, with a journal page: a long title over several paragraphs ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'The Monday Loaf', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);
{
  const JOURNAL_TITLE = 'What a winter of slow fermentation taught us about sourdough, patience and the early market crowd';
  await apply([{ type: 'page.create', title: 'Journal', route: '/journal/' }], 'Add the journal page');
  const page = Object.values((await snapshot()).state.pages).find((p) => p.title === 'Journal');
  const owner = { kind: 'page', id: page.id };
  for (const id of [...page.rootIds]) await apply([{ type: 'node.remove', owner, nodeId: id }], 'Clear');
  // One section holding the story, so it sits in the site's column with the theme's padding, as a written page does.
  await apply([{ type: 'node.insert', owner, newNodeId: 'n_story0001', parentId: null, primitive: 'container' }], 'Story');
  const parentId = 'n_story0001';
  const [{ nodeId: h1 }] = await apply(
    [{ type: 'node.insert', owner, parentId, primitive: 'heading', text: JOURNAL_TITLE, index: 0 }],
    'Title'
  );
  await apply([{ type: 'node.setContent', owner, nodeId: h1, field: 'tag', value: 'h1' }], 'Make it the title');
  const paras = [
    'We started the winter with one starter and a borrowed proving cabinet. By March we had three, each with its own temper, and a schedule that bent around the coldest mornings rather than the clock.',
    'The long, cold rise changed more than the crumb. Loaves that once came out pale and tight now crackle as they cool, and the market crowd that arrives before seven has learned to ask which batch is warmest.',
    'This journal is where we keep what we learn: the flours that held up, the hydration that did not, and the small changes to the morning that let us open on time with the shelves full.'
  ];
  let i = 1;
  await apply([{ type: 'node.insert', owner, parentId, primitive: 'heading', text: 'The first cold month', index: i++ }], 'Subheading');
  for (const text of paras) await apply([{ type: 'node.insert', owner, parentId, primitive: 'paragraph', text, index: i++ }], 'Paragraph');
}

await showStylesSection(win, 'tok-text');
await pause(500);
await openFold();

// ---- A laptop's window, styling the phone: the masthead, then the journal ----
await size(LAPTOP);
await canvasWidth('Phone');
await shot('laptop-masthead', SCALE, { whole: true });
await openPageNamed('Journal');
await shot('laptop-journal', SCALE, { whole: true });
// The sample switched to a desktop's sizes in the short window: the five choices must still fit under it.
await win.locator(`${SCALE} .ss-scale-sample-head`).getByRole('radio', { name: 'Desktop', exact: true }).click();
await pause(500);
await shot('laptop-desktop-sample', SCALE, { whole: true });
await win.locator(`${SCALE} .ss-scale-sample-head`).getByRole('radio', { name: 'Phone', exact: true }).click();

// ---- A wide window, at Desktop: the journal, then the masthead ----
await size(WIDE);
await canvasWidth('Desktop');
await shot('wide-journal', SCALE, { whole: true });
await openPageNamed('Home');
await shot('wide-masthead', SCALE, { whole: true });

// ---- The panel alone, in both themes: the scale and its comparison as an owner first opens it ----
await shot('dock-rest', SCALE, { themes: ['light', 'dark'] });

// ---- Pointing at another scale: what it would do, before it is chosen (canvas and panel) ----
await scrollToEl(SCALE_TOP);
await option('Editorial').scrollIntoViewIfNeeded();
await option('Editorial').hover();
await pause(1200);
await shot('hover', SCALE, { keepMouse: true, whole: true, at: null });

// ---- A scale chosen: the panel and canvas, with what choosing it says at the foot of the window ----
await option('Bold display').click();
await pause(2200);
await shot('chosen', SCALE, { whole: true, at: null });

// ---- Keyboard: the chooser focused, an arrow moving the choice ----
await scrollToEl(SCALE_TOP);
await win.locator(`${SCALE} .ss-scale-choices [role="radio"][tabindex="0"]`).first().focus();
await win.keyboard.press('Tab');
await win.keyboard.press('Shift+Tab');
await win.keyboard.press('ArrowUp');
await pause(2000);
await shot('keys', `${SCALE} :focus-visible`, { at: null, whole: true });
await win.evaluate(() => document.activeElement?.blur());

// ---- The exact sizes, folded under the choices ----
const exact = win.locator(`${SCALE} details.ss-scale-exact`);
if (!(await exact.evaluate((d) => d.open))) await exact.locator('summary').click();
await pause(400);
await exact.scrollIntoViewIfNeeded();
await shot('exact', `${SCALE} .ss-type-specimen`, { at: null });

// ---- Sizes of the owner's own: a heading changed by hand, so no scale fits ----
await apply([{ type: 'token.set', tokenId: 'text.h1', value: { size: '3.1rem' } }], 'Design capture: own heading size');
await shot('custom', SCALE);

// ---- Back to fine tuning one style: Heading 1 opened from its name in Exact sizes ----
await openFold();
if (!(await exact.evaluate((d) => d.open))) await exact.locator('summary').click();
await pause(300);
await exact.getByRole('button', { name: 'Heading 1', exact: true }).click();
await pause(900);
await shot('fine-tune', `${PANEL} .ss-text.open`, { at: null });
// ---- And back: a style far down the list open, the scale's row opened again from where the pane is scrolled ----
await win.locator(`${PANEL} .ss-text-toggle`, { hasText: 'Small' }).first().click();
await pause(700);
await win.locator(`${PANEL} [data-testid="ss-scale-fold"]`).click();
await pause(700);
await shot('reopen', SCALE, { at: null });
await win.locator(`${PANEL} .ss-text.open .ss-text-toggle`).first().click();
await pause(200);
await openFold();

// ---- The narrowest dock ----
const resizer = win.locator('.seam.right .resizer');
const box = await resizer.boundingBox();
if (box) {
  await win.mouse.move(box.x + box.width / 2, box.y + 200);
  await win.mouse.down();
  await win.mouse.move(box.x + 260, box.y + 200, { steps: 6 });
  await win.mouse.up();
  await pause(600);
}
await shot('narrow', SCALE);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`type scale capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
