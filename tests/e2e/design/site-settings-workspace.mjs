// Design capture for the Site settings workspace: its groups listed in the sidebar and the chosen group's fields in the
// canvas's place. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_ONLY=list] node tests/e2e/design/site-settings-workspace.mjs
//
// The sidebar's list of groups comes first, at 1180 × 760 (`list-*`): with Developer mode on and off, in Content mode,
// with hover, keyboard focus and the open group at once, with the two rows that say a live state, and in the narrowest
// sidebar. DESIGN_ONLY=list stops there.
//
// Drives the real (built) app with a populated business project, seeds two redirects through the same project:apply
// channel the editor uses, and writes `{state}--{theme}.png`, the whole window: each group as it first opens, with every
// section opened, and scrolled through where it is long, in light and dark, at 1440 × 900 and 1180 × 760. Every capture
// is checked on screen after it settles, and a state that did not render throws instead of writing a wrong image.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, openAppSettings } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('site settings workspace capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'site-settings-workspace');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-site-settings-')));
const { app, win } = await launch(WORK);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 1180, height: 760 };

await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

const view = '.site-settings-view';
const groupSel = (g) => `${view} .ssv-group[data-ssv-group="${g}"]:not([hidden])`;
const scroller = `${view} .ssv-scroll`;

/** Capture `state` per theme, the whole window. `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = ['light', 'dark'], before } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(250);
    if (before) await before();
    await win.mouse.move(2, 600);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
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
  await pause(900);
};
const scrollTo = (fraction) =>
  win.evaluate(
    ([s, f]) => {
      const el = document.querySelector(s);
      el.scrollTop = (el.scrollHeight - el.clientHeight) * f;
    },
    [scroller, fraction]
  );
/** Scroll the group so `sel` sits `offset` pixels below the scroller's top edge. */
const scrollToEl = (sel, offset = 24) =>
  win.evaluate(
    ([s, scr, o]) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`nothing matches ${s}`);
      const box = document.querySelector(scr);
      box.scrollTop = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o;
    },
    [sel, scroller, offset]
  );
const choose = async (g) => {
  await win.locator(`.ssg-row[data-group="${g}"]`).click();
  await win.locator(groupSel(g)).waitFor();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(400);
};
/** Open every closed section of the group showing. */
const openAll = async (g) => {
  for (let i = 0; i < 8; i++) {
    const closed = win.locator(`${groupSel(g)} .section-head[aria-expanded="false"]`);
    if (!(await closed.count())) break;
    await closed.first().click();
    await pause(250);
  }
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
};

// ---- A populated business site, with two redirects of its own ----
await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
await pause(1500);
await mustApply(
  [
    { type: 'redirect.add', from: '/old-services/', to: '/' },
    { type: 'redirect.add', from: '/brochure.html', to: '/', temporary: true }
  ],
  'Design capture: redirects'
);

await win.locator('[data-rail="site"]').first().click();
await win.locator(view).waitFor();
await pause(600);

// ---- The sidebar's list of groups (#3630), at 1180 × 760: every group (Developer mode on), the usual list (off), Content
// mode's one group, hover, keyboard focus and the open group side by side, the two rows that say a live state, and the
// narrowest sidebar. The sidebar shots are the window cut to the rail and sidebar; `DESIGN_ONLY=list` stops after them. ----
{
  const sidebar = '#editor-sidebar';
  /** The sidebar, cut from the window, with the rail beside it, so the list is read at the size it is used. */
  const clipShot = async (state, check, { themes = ['light', 'dark'], before, pointer, extra = 0 } = {}) => {
    for (const theme of themes) {
      // Every theme starts from the same place: no tooltip open, nothing focused, the pointer off the list. (Not Escape,
      // which closes the workspace.)
      await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
      await win.mouse.move(700, 700);
      await win.emulateMedia({ colorScheme: theme });
      await pause(450);
      if (before) await before();
      if (pointer) await win.locator(pointer).hover();
      else await win.mouse.move(700, 700);
      // Long enough for a row's tooltip to open under the pointer.
      await pause(pointer ? 700 : 250);
      const visible = await win
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false);
      if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
      const box = await win.locator(sidebar).boundingBox();
      if (!box || box.width < 100) throw new Error(`state "${state}" (${theme}): no sidebar to cut; refusing to write`);
      const path = join(OUT, `${state}--${theme}.png`);
      await win.screenshot({ path, clip: { x: 0, y: 0, width: Math.ceil(box.x + box.width + 1 + extra), height: NARROW.height } });
      written.push(path);
      console.log('wrote', path);
    }
    await win.emulateMedia({ colorScheme: 'light' });
  };
  const listed = () => win.locator('.ssg-row').evaluateAll((els) => els.map((e) => e.dataset.group).join(','));
  const expectListed = async (want) => {
    for (let i = 0; i < 40 && (await listed()) !== want; i++) await pause(150);
    const got = await listed();
    if (got !== want) throw new Error(`the list shows ${got}, not ${want}`);
  };
  /** Developer mode switched as the author switches it, in App settings, so the editor's list follows it. */
  const developerMode = async (on) => {
    await openAppSettings(win);
    const sw = win.getByRole('switch', { name: 'Developer mode' });
    await sw.waitFor();
    if ((await sw.getAttribute('aria-checked')) !== String(on)) await sw.click();
    for (let i = 0; i < 40 && (await sw.getAttribute('aria-checked')) !== String(on); i++) await pause(150);
    await win.keyboard.press('Escape');
    await win.locator('.modal').waitFor({ state: 'detached' });
    await pause(400);
  };
  const ALL = 'details,visibility,search,redirects,text,project,code,commerce,deployment';
  const USUAL = 'details,visibility,search,redirects,text,project,code,commerce';
  await win.setViewportSize(NARROW);
  await pause(700);

  // Every group: Developer mode on adds Deployment and API endpoints.
  await developerMode(true);
  await expectListed(ALL);
  await choose('details');
  await shot('list-all', '.ssg-row[data-group="deployment"]');
  await clipShot('list-all-sidebar', '.ssg-row[data-group="deployment"]');

  // Hover, keyboard focus and the open group at once: Visibility open, focus on Redirects (reached by Tab from Site
  // search, so it shows as keyboard focus), the pointer over Integrations and code. Wide enough
  // to show the tooltip, where each row says what it holds.
  await choose('visibility');
  await clipShot('list-states-sidebar', '.ssg-row[data-group="redirects"]:focus-visible', {
    pointer: '.ssg-row[data-group="code"]',
    extra: 300,
    before: async () => {
      await win.locator('.ssg-row[data-group="search"]').focus();
      await win.keyboard.press('Tab');
    }
  });
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  // Keyboard focus on the open group itself (Shift+Tab from Site search): focus and the open row's ring both show.
  await clipShot('list-focus-open-sidebar', '.ssg-row[data-group="visibility"][aria-current]:focus-visible', {
    before: async () => {
      await win.locator('.ssg-row[data-group="search"]').focus();
      await win.keyboard.press('Shift+Tab');
    }
  });
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

  // The usual list: Developer mode off.
  await developerMode(false);
  await expectListed(USUAL);
  await choose('details');
  await shot('list-usual', '.ssg-row[data-group="text"]');

  // The two rows that say a live state in place of what they hold: where the site lives, and that it is held.
  await mustApply([{ type: 'site.update', baseUrl: 'https://harbourlane.studio' }], 'Design capture: address');
  await mustApply([{ type: 'site.update', visibility: 'coming-soon' }], 'Design capture: coming soon');
  await choose('redirects');
  await clipShot('list-live-sidebar', '.ssg-row[data-group="visibility"]');

  // Content mode: the website's own groups are locked away, and Project is the one left.
  const key = await win.evaluate(async () => (await window.builder.project.snapshot()).workspaceKey);
  const lock = (mode) => win.evaluate(({ key, mode }) => window.builder.project.setEditingMode(key, mode), { key, mode });
  if (!(await lock('content'))?.ok) throw new Error('could not turn Content mode on');
  await expectListed('project');
  await win.locator('.mode-band.content-mode').waitFor({ timeout: 15000 });
  // The band slides in above the workspace: the row has to be where it settles, inside the window, before it is taken.
  const settled = async () => {
    const box = await win.locator('.ssg-row[data-group="project"]').boundingBox();
    return !!box && box.y > 40 && box.y + box.height < NARROW.height - 40;
  };
  for (let i = 0; i < 40 && !(await settled()); i++) await pause(150);
  await pause(800);
  if (!(await settled())) {
    if (process.env.DESIGN_DEBUG_DIR) await win.screenshot({ path: join(process.env.DESIGN_DEBUG_DIR, 'content-mode-unsettled.png') });
    throw new Error(
      `Content mode: the Project row is not inside the window (${JSON.stringify(await win.locator('.ssg-row[data-group="project"]').boundingBox())}); refusing to write`
    );
  }
  await shot('list-content-mode', '.ssg-row[data-group="project"]');
  if (!(await lock('full'))?.ok) throw new Error('could not turn Content mode off');
  await expectListed(USUAL);

  // The narrowest sidebar (Home on its splitter), every group and the longest live states: a long address, and a public
  // site hidden from search engines. What wraps, and how.
  await mustApply([{ type: 'site.update', visibility: 'public' }], 'Design capture: public');
  await mustApply(
    [{ type: 'site.update', baseUrl: 'https://www.harbourlanestudio-interiors.co.uk/journal', noindex: true }],
    'Design capture: long address, unlisted'
  );
  await developerMode(true);
  await expectListed(ALL);
  await win.getByRole('separator', { name: 'Resize sidebar' }).focus();
  await win.keyboard.press('Home');
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(500);
  const narrowed = (await win.locator(sidebar).boundingBox())?.width ?? 0;
  if (narrowed > 210) throw new Error(`the sidebar did not narrow (${narrowed}px); refusing to write`);
  await choose('redirects');
  await clipShot('list-narrow-sidebar', '.ssg-row[data-group="visibility"] .ssg-state');

  // Back as the rest of this capture expects it: the default width (a double-click on the seam), Developer mode off,
  // no address, listed.
  await win.getByRole('separator', { name: 'Resize sidebar' }).dblclick();
  await pause(400);
  const restored = (await win.locator(sidebar).boundingBox())?.width ?? 0;
  if (restored <= narrowed) throw new Error(`the sidebar stayed at ${restored}px after a double-click on its seam`);
  await developerMode(false);
  await expectListed(USUAL);
  await mustApply([{ type: 'site.update', baseUrl: '', noindex: false }], 'Design capture: no address, listed');
  await win.setViewportSize(WIDE);
  await pause(500);
  if (process.env.DESIGN_ONLY === 'list') {
    await app.close();
    rmSync(WORK, { recursive: true, force: true });
    const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
    console.log(`site settings list capture: ${written.length} written, ${count} PNGs in ${OUT}`);
    if (errors.length) console.log('page errors:\n' + errors.join('\n'));
    if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
    process.exit(0);
  }
}

const groups = await win.locator('.ssg-row').evaluateAll((els) => els.map((e) => e.dataset.group));
console.log('groups', groups.join(', '));
for (const g of ['details', 'project', 'visibility', 'search', 'redirects', 'code', 'text'])
  if (!groups.includes(g)) throw new Error(`no "${g}" group in the list`);

// ---- Each group as it first opens, then with every section open, at 1440 ----
for (const g of ['details', 'project', 'visibility', 'search', 'redirects', 'code', 'text']) {
  await choose(g);
  await shot(g, groupSel(g), { before: () => scrollTo(0) });
  await openAll(g);
  await shot(`${g}-open`, groupSel(g), { themes: ['light'], before: () => scrollTo(0) });
}
// The long ones, further down.
await choose('details');
await shot('details-publisher', `${groupSel('details')} #site-identity-kind`, {
  before: () => scrollToEl(`${groupSel('details')} #site-identity-kind`, 120)
});
await shot('details-images', `${groupSel('details')} #site-favicon`, {
  themes: ['light'],
  before: () => scrollToEl(`${groupSel('details')} #site-favicon`, 120)
});
await choose('visibility');
await shot('visibility-open-mid', groupSel('visibility'), { before: () => scrollTo(0.5) });
await choose('code');
await shot('code-open-mid', groupSel('code'), { themes: ['light'], before: () => scrollTo(0.6) });
await choose('text');
await shot('text-open-mid', groupSel('text'), { themes: ['light'], before: () => scrollTo(0.5) });

// ---- The longest explanation: Who can see the site's info, open ----
await choose('visibility');
await scrollTo(0);
// Pressed open, so it stays while the pointer is moved out of the way.
await win.locator(`${groupSel('visibility')} button.info-tip[aria-label="About Who can see the site"]`).click();
await pause(400);
await shot('visibility-info', '.info-bubble[role="tooltip"]', { themes: ['light'] });
await win.keyboard.press('Escape');
await pause(300);

// ---- The narrower window ----
await win.setViewportSize(NARROW);
await pause(700);
for (const g of ['details', 'visibility']) {
  await choose(g);
  await shot(`${g}-narrow`, groupSel(g), { before: () => scrollTo(0) });
}
await win.setViewportSize(WIDE);

// ---- The site held behind a holding page: the sidebar says so in Visibility's row ----
await mustApply([{ type: 'site.update', visibility: 'coming-soon' }], 'Design capture: coming soon');
await choose('visibility');
await shot('visibility-held', `.ssg-row[data-group="visibility"] .ssg-state`, { before: () => scrollTo(0) });

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`site settings workspace capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
