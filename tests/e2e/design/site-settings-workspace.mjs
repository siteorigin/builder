// Design capture for the Site settings workspace: its groups listed in the sidebar and the chosen group's fields in the
// canvas's place. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/site-settings-workspace.mjs
//
// Drives the real (built) app with a populated business project, seeds two redirects through the same project:apply
// channel the editor uses, and writes `{state}--{theme}.png`, the whole window: each group as it first opens, with every
// section opened, and scrolled through where it is long, in light and dark, at 1440 × 900 and 1180 × 760. Every capture
// is checked on screen after it settles, and a state that did not render throws instead of writing a wrong image.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch } from '../harness.mjs';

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
    const visible = await win.locator(check).first().isVisible().catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

const apply = (operations, label) => win.evaluate(([ops, l]) => window.builder.project.apply({ operations: ops }, { label: l }), [operations, label]);
const mustApply = async (operations, label) => {
  const r = await apply(operations, label);
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(900);
};
const scrollTo = (fraction) => win.evaluate(([s, f]) => {
  const el = document.querySelector(s);
  el.scrollTop = (el.scrollHeight - el.clientHeight) * f;
}, [scroller, fraction]);
/** Scroll the group so `sel` sits `offset` pixels below the scroller's top edge. */
const scrollToEl = (sel, offset = 24) => win.evaluate(([s, scr, o]) => {
  const el = document.querySelector(s);
  if (!el) throw new Error(`nothing matches ${s}`);
  const box = document.querySelector(scr);
  box.scrollTop = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o;
}, [sel, scroller, offset]);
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
const groups = await win.locator('.ssg-row').evaluateAll((els) => els.map((e) => e.dataset.group));
console.log('groups', groups.join(', '));
for (const g of ['details', 'project', 'visibility', 'search', 'redirects', 'code', 'text']) if (!groups.includes(g)) throw new Error(`no "${g}" group in the list`);

// ---- Each group as it first opens, then with every section open, at 1440 ----
for (const g of ['details', 'project', 'visibility', 'search', 'redirects', 'code', 'text']) {
  await choose(g);
  await shot(g, groupSel(g), { before: () => scrollTo(0) });
  await openAll(g);
  await shot(`${g}-open`, groupSel(g), { themes: ['light'], before: () => scrollTo(0) });
}
// The long ones, further down.
await choose('details');
await shot('details-publisher', `${groupSel('details')} #site-identity-kind`, { before: () => scrollToEl(`${groupSel('details')} #site-identity-kind`, 120) });
await shot('details-images', `${groupSel('details')} #site-favicon`, { themes: ['light'], before: () => scrollToEl(`${groupSel('details')} #site-favicon`, 120) });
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

// ---- The site held behind a holding page: the sidebar says so in Search visibility's row ----
await mustApply([{ type: 'site.update', visibility: 'coming-soon' }], 'Design capture: coming soon');
await choose('visibility');
await shot('visibility-held', `.ssg-row[data-group="visibility"] .ssg-state`, { before: () => scrollTo(0) });

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`site settings workspace capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
