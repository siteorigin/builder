// Design capture for Site settings' Crawlers section with a Custom policy (#6833): the preset it starts from, each kind of
// crawler's own decision and the crawlers set apart from it. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/crawler-policy.mjs
//
// Drives the real (built) app at 1280 × 800 with a populated business project, sets the policy through the same
// project:apply channel the editor uses, and writes `{state}--{theme}.png`: the whole window, in light and dark.
//
// - `untouched-top`, `untouched-bottom`: Custom as it first opens, starting from "Allow AI search and citations, block AI
//   training", nothing chosen yet.
// - `mixed-search`, `mixed-training`: AI search blocked as a group with Claude-SearchBot allowed, and GPTBot allowed among
//   the training crawlers the preset blocks.
// - `mixed-all`: the four kinds at once, the window made tall enough to show them, cut to the Crawlers section.
// - `mixed-focus`: keyboard focus on a crawler's control.
// - `mixed-reset-focus`: keyboard focus on GPTBot's reset mark; `mixed-group-reset-focus` on AI search's.
// - `mixed-reset`: Claude-SearchBot handed back to its group by its reset, pressed from the keyboard, with focus where
//   it lands.
// - `edge`: choices that change nothing: AI training blocked as a group as the preset already does, ClaudeBot blocked on
//   its own as its group already does, and Search engines blocked with Googlebot let in.
// - `readonly-training`: the edge policy in a project another window holds, so every control is held.
//
// Every capture is checked after it settles, against the policy the project holds and the window, and a state that
// did not render throws instead of writing a wrong image.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('crawler policy capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'crawler-policy');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-crawlers-')));
const SIZE = { width: 1280, height: 800 };
const { app, win } = await launch(WORK, {}, { viewport: SIZE });
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

const view = '.site-settings-view';
const group = `${view} .ssv-group[data-ssv-group="visibility"]:not([hidden])`;
const scroller = `${view} .ssv-scroll`;
const section = `${group} .section[data-section="site-crawlers"]`;
/** A crawler's control, or a kind's (`group-ai-search`), by the id the panel gives it. */
const control = (token) => `${section} [id="site-crawler-${token}"]`;

const blur = () => win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

/** Capture `state` per theme, the whole window. `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = ['light', 'dark'], before, keepFocus = false } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    if (!keepFocus) await blur();
    if (before) await before();
    await win.mouse.move(640, 790);
    await pause(250);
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
const policy = () => win.evaluate(async () => (await window.builder.project.snapshot()).state.site.crawlerPolicy ?? null);
const sorted = (v) => JSON.stringify(v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort()) : v);
/**
 * Set the whole Custom policy, then check the project holds it. A patch only changes the kinds and crawlers it names,
 * so the policy leaves Custom first (which drops its rules) and comes back to it from `base` with `groups` and
 * `overrides`.
 */
async function setPolicy({ base, groups = {}, overrides = {} }, label) {
  const r = await apply(
    [
      { type: 'site.update', crawlerPolicy: { preset: base } },
      { type: 'site.update', crawlerPolicy: { preset: 'custom', groups, overrides } }
    ],
    label
  );
  if (!r?.ok) throw new Error(`could not apply "${label}": ${JSON.stringify(r?.error)}`);
  await pause(900);
  const got = await policy();
  const want = { preset: 'custom', base, groups, overrides };
  for (const [k, v] of Object.entries(want)) {
    const has = got?.[k] ?? (typeof v === 'object' ? {} : undefined);
    if (sorted(has) !== sorted(v))
      throw new Error(`"${label}": the project holds ${k} = ${JSON.stringify(got?.[k])}, not ${JSON.stringify(v)}`);
  }
}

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

// ---- A populated business site, its Visibility group open at Crawlers ----
await createProject(win, { name: 'Alder & Finch', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
await pause(1500);
await setPolicy({ base: 'block-ai-training' }, 'Design capture: Custom');
await win.locator('[data-rail="site"]').first().click();
await win.locator(view).waitFor();
await win.locator(`.ssg-row[data-group="visibility"]`).click();
await win.locator(group).waitFor();
await pause(500);
const head = win.locator(`${section} .section-head`).first();
if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
await win.locator(control('base')).waitFor();
await pause(400);
// Every kind and every listed crawler has its control.
for (const id of [
  'group-search',
  'group-ai-search',
  'group-ai-assistant',
  'group-ai-training',
  'Claude-SearchBot',
  'GPTBot',
  'Meta-ExternalAgent'
])
  if (!(await win.locator(control(id)).count())) throw new Error(`no control for ${id}`);

// ---- Custom as it first opens ----
await shot('untouched-top', control('group-ai-search'), { before: () => scrollToEl(control('preset'), 44) });
await shot('untouched-bottom', control('group-ai-training'), { before: () => scrollToEl(control('group-ai-assistant'), 40) });

// ---- The mixed case the issue describes ----
await setPolicy(
  { base: 'block-ai-training', groups: { 'ai-search': 'disallow' }, overrides: { 'Claude-SearchBot': 'allow', GPTBot: 'allow' } },
  'Design capture: mixed'
);
await shot('mixed-search', control('Claude-SearchBot'), { before: () => scrollToEl(control('group-ai-search'), 140) });
await shot('mixed-training', control('GPTBot'), { before: () => scrollToEl(control('group-ai-training'), 120) });

// The four kinds at once: the window made tall enough, cut to the section from Starts from to the last crawler.
{
  await win.setViewportSize({ width: SIZE.width, height: 2400 });
  await pause(700);
  for (const theme of ['light', 'dark']) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    await blur();
    await scrollToEl(control('base'), 80);
    await win.mouse.move(640, 2390);
    await pause(300);
    const top = await win.locator(control('base')).boundingBox();
    const last = await win.locator(control('Meta-ExternalAgent')).boundingBox();
    const body = await win.locator(`${section} .section-body`).first().boundingBox();
    if (!top || !last || !body) throw new Error('mixed-all: the section did not lay out; refusing to write');
    if (last.y + last.height > 2400 - 8) throw new Error('mixed-all: the last crawler runs past the window; refusing to write');
    // From Starts from's label, which sits over its select.
    const y = Math.max(0, top.y - 34);
    const path = join(OUT, `mixed-all--${theme}.png`);
    const png = await win.screenshot({
      clip: { x: body.x - 16, y, width: body.width + 32, height: Math.ceil(last.y + last.height + 24 - y) }
    });
    writeFileSync(path, png);
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await win.setViewportSize(SIZE);
  await pause(700);
}

// Keyboard focus on PerplexityBot's control, reached with Tab, so it shows as keyboard focus.
await shot('mixed-focus', control('PerplexityBot'), {
  keepFocus: true,
  before: async () => {
    await scrollToEl(control('group-ai-search'), 140);
    // The element that takes focus for the control: itself, or the option a roving group leaves in the tab order.
    await win.evaluate((sel) => {
      const el = document.querySelector(sel);
      const target = el.matches('select, button, input') ? el : el.querySelector('[tabindex="0"], button, select');
      target.focus();
    }, control('PerplexityBot'));
    await win.keyboard.press('Shift+Tab');
    await win.keyboard.press('Tab');
    await pause(150);
    const ok = await win.evaluate((sel) => {
      const el = document.querySelector(sel);
      const a = document.activeElement;
      return !!a && (a === el || el.contains(a)) && a.matches(':focus-visible');
    }, control('PerplexityBot'));
    if (!ok) throw new Error('mixed-focus: keyboard focus is not on PerplexityBot’s control; refusing to write');
    await scrollToEl(control('group-ai-search'), 140);
  }
});
await blur();

/** Keyboard focus on the button `sel` names, reached with Shift+Tab then Tab so it shows as keyboard focus. */
const keyFocus = async (sel, name) => {
  const n = await win.locator(sel).count();
  if (n !== 1) throw new Error(`${name}: ${n} buttons match ${sel}`);
  await win.locator(sel).focus();
  await win.keyboard.press('Shift+Tab');
  await win.keyboard.press('Tab');
  await pause(150);
  const ok = await win.evaluate(
    (s) => document.activeElement === document.querySelector(s) && document.activeElement.matches(':focus-visible'),
    sel
  );
  if (!ok) throw new Error(`${name}: keyboard focus is not on ${sel}; refusing to write`);
};
await shot('mixed-reset-focus', control('GPTBot'), {
  keepFocus: true,
  before: async () => {
    await scrollToEl(control('group-ai-training'), 120);
    await keyFocus(`${section} button[aria-label^="Set GPTBot back"]`, 'mixed-reset-focus');
  }
});
await shot('mixed-group-reset-focus', control('group-ai-search'), {
  themes: ['light'],
  keepFocus: true,
  before: async () => {
    await scrollToEl(control('group-ai-search'), 140);
    await keyFocus(`${section} button[aria-label^="Set AI search back"]`, 'mixed-group-reset-focus');
  }
});
await blur();

// Claude-SearchBot handed back to its group through its own reset, pressed from the keyboard: the capture shows where
// focus lands once the reset has gone.
{
  await scrollToEl(control('group-ai-search'), 140);
  const reset = win.locator(
    `${section} button[aria-label^="Set Claude-SearchBot back"], ${section} button[aria-label^="Reset Claude-SearchBot"]`
  );
  const n = await reset.count();
  if (n !== 1) throw new Error(`mixed-reset: ${n} reset controls name Claude-SearchBot`);
  await reset.focus();
  await win.keyboard.press('Shift+Tab');
  await win.keyboard.press('Tab');
  await win.keyboard.press('Enter');
  await pause(900);
  const got = await policy();
  if (got?.overrides?.['Claude-SearchBot']) throw new Error('mixed-reset: Claude-SearchBot still has a choice of its own');
  await shot('mixed-reset', control('Claude-SearchBot'), { keepFocus: true, before: () => scrollToEl(control('group-ai-search'), 140) });
  const focused = await win.evaluate(() => {
    const a = document.activeElement;
    return a ? `${a.tagName.toLowerCase()}#${a.id}` : 'nothing';
  });
  console.log('mixed-reset: focus is on', focused);
}
await blur();

// ---- Choices that change nothing, and a kind blocked with one let in ----
await setPolicy(
  {
    base: 'block-ai-training',
    groups: { search: 'disallow', 'ai-training': 'disallow' },
    overrides: { Googlebot: 'allow', ClaudeBot: 'disallow' }
  },
  'Design capture: edge'
);
await shot('edge-search', control('Googlebot'), { themes: ['light'], before: () => scrollToEl(control('preset'), 44) });
await shot('edge-training', control('ClaudeBot'), { themes: ['light'], before: () => scrollToEl(control('group-ai-training'), 120) });

// ---- Read-only: the same project, held by another window ----
{
  const dir = (await win.evaluate(() => window.builder.project.snapshot())).dir;
  await win.evaluate(() => window.builder.projects.close());
  await win.waitForSelector('.welcome');
  writeFileSync(
    join(dir, '.siteorigin/lock.json'),
    JSON.stringify({ pid: process.pid, host: hostname(), instance: 'another-window', started: new Date().toISOString() })
  );
  const r = await win.evaluate((d) => window.builder.projects.open(d), dir);
  if (!r?.ok) throw new Error(`readonly: the project did not open (${r?.message ?? ''})`);
  await win.waitForSelector('.editor');
  if (!(await win.evaluate(() => window.builder.project.snapshot())).readOnly) throw new Error('readonly: the project is not read-only');
  await pause(1500);
  if (
    !(await win
      .locator(view)
      .isVisible()
      .catch(() => false))
  )
    await win.locator('[data-rail="site"]').first().click();
  await win.locator(view).waitFor();
  await win.locator(`.ssg-row[data-group="visibility"]`).click();
  await win.locator(group).waitFor();
  await pause(500);
  const h = win.locator(`${section} .section-head`).first();
  if ((await h.getAttribute('aria-expanded')) === 'false') await h.click();
  await win.locator(control('ClaudeBot')).waitFor();
  if (!(await win.locator(control('ClaudeBot')).isDisabled())) throw new Error('readonly: ClaudeBot’s control is not held');
  if (await win.locator(`${section} .reset-dot`).count()) throw new Error('readonly: a reset mark shows on a held policy');
  await shot('readonly-training', control('ClaudeBot'), { before: () => scrollToEl(control('group-ai-training'), 120) });
}

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`crawler policy capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
