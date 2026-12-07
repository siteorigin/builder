// Design capture harness for the Components tab in the left rail (#3469, #3481): the site's components in their four
// groups, the theme's catalogue by category (one opened, and its name's jump there), a card chosen with where it is used,
// its actions and menu, Copy and the copied state, search (by the theme's name too) and the filters,
// a theme component opened read-only over the canvas, one of the author's own in Component Studio beside the list, and
// the narrowest rail. Drives the real built app and writes one PNG per state and theme. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/components-view.mjs
//
// Each capture is verified on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `components-{state}--{theme}.png`. Panel states are cropped to the
// rail, the panel and a strip of canvas; `full` states are the whole window.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOD, openAppSettings } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('components tab capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
// Defaults to a folder under the OS temp folder; set DESIGN_CAPTURE_DIR to keep the images elsewhere.
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'components-view');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-components-')));
const THEMES = ['light', 'dark'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 900 });
await win.waitForSelector('.welcome');
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const panel = win.locator('.side-panel-view:not([hidden]) .components-panel');
const body = panel.locator('.cmp-body');

await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** Thumbnails arrive asynchronously: wait for those on screen, so a capture never shows one still loading. */
async function settled(state) {
  const ok = await win
    .waitForFunction(
      () => {
        const view = document.querySelector('.side-panel-view:not([hidden])');
        if (!view) return true;
        const box = view.getBoundingClientRect();
        const onScreen = (el) => {
          const r = el.getBoundingClientRect();
          return r.bottom > box.top && r.top < box.bottom;
        };
        const pending = [...view.querySelectorAll('.component-thumb[data-thumb="pending"]')].filter(onScreen);
        const imgs = [...view.querySelectorAll('img.insert-shot')].filter(onScreen);
        const loading = document.querySelectorAll('[data-preview-state="loading"]').length;
        return !pending.length && !loading && imgs.every((i) => i.complete && i.naturalWidth > 0);
      },
      null,
      { timeout: 30000 }
    )
    .then(() => true)
    .catch(() => false);
  if (!ok) console.log(`note: "${state}" still shows a pending thumbnail or a loading preview`);
}

/**
 * Capture a state; `check` must be visible at the moment of capture. `opts.full` captures the whole window, otherwise
 * the rail, the panel and a strip of canvas. `opts.keepPointer` leaves the mouse where it is.
 */
async function shot(state, check, themes = THEMES, opts = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!opts.keepPointer) {
      await win.mouse.move(900, 6, { steps: 6 });
      await pause(500);
    }
    await pause(200);
    await settled(state);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `components-${state}--${theme}.png`);
    if (opts.full) await win.screenshot({ path });
    else {
      const box = await win.locator('.side-panel').boundingBox();
      if (!box) throw new Error(`state "${state}": the side panel has no box; refusing to write`);
      await win.screenshot({ path, clip: { x: 0, y: 0, width: Math.round(box.x + box.width + 140), height: 900 } });
    }
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const rail = (name) => win.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
const openTab = async () => {
  if ((await rail('Components').getAttribute('aria-pressed')) !== 'true') await rail('Components').click();
  await panel.waitFor();
  await pause(300);
};
const search = async (text) => {
  await panel.getByRole('searchbox', { name: 'Search components' }).fill(text);
  await pause(400);
};
const scrollPanel = async (to) => {
  await body.evaluate((el, to) => el.scrollTo({ top: to === 'end' ? el.scrollHeight : to, behavior: 'instant' }), to);
  await pause(250);
};
const scrollTo = async (selector) => {
  await panel
    .locator(selector)
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await pause(250);
};
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r?.ok) throw new Error(`${label}: ${r?.error?.message ?? JSON.stringify(r).slice(0, 200)}`);
      return r.results;
    },
    [operations, label]
  );
const snap = () => win.evaluate(async () => await window.builder.project.snapshot());
const snapshot = async () => (await snap()).state;
const esc = (s) => s.replace(/[()[\].*+?^$|\\]/g, '\\$&');
/** A card in the tab, by its component's exact name. */
const card = (name) => panel.locator('.cmp-card', { has: win.locator('strong', { hasText: new RegExp(`^${esc(name)}$`) }) }).first();
const lineOf = (name) =>
  panel.locator('.cmp-row', { has: win.locator('.cmp-card strong', { hasText: new RegExp(`^${esc(name)}$`) }) }).first();

// ---- A populated project ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1500);

// ---- Before any component of the author's own: the tab offers to make one ----
await openTab();
await scrollPanel(0);
await shot('empty-own', '.cmp-group[data-group="own"] .cmp-empty', ['light']);

// ---- The author's own components, made the way the app makes them ----
let st = await snapshot();
const pages = st.site.pageOrder;
const home = { kind: 'page', id: st.site.homePageId ?? pages[0] };
const about = { kind: 'page', id: pages[1] ?? pages[0] };
const contact = { kind: 'page', id: pages[2] ?? pages[0] };

// A card made from a group, as Create component does, placed on two pages, and a separate copy of one placement.
const [{ nodeId: section }] = await apply(
  [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }],
  'Insert Section'
);
const [{ nodeId: stack }] = await apply(
  [{ type: 'node.insert', owner: home, parentId: section, slot: 'content', primitive: 'stack' }],
  'Insert Stack'
);
await apply(
  [
    { type: 'node.insert', owner: home, parentId: stack, primitive: 'image' },
    { type: 'node.insert', owner: home, parentId: stack, primitive: 'heading', text: 'Mara Ellison' },
    {
      type: 'node.insert',
      owner: home,
      parentId: stack,
      primitive: 'paragraph',
      text: 'Lead architect. Twelve years of coastal homes and quiet studios.'
    },
    { type: 'node.insert', owner: home, parentId: stack, primitive: 'button', text: 'View projects' }
  ],
  'Fill card'
);
await apply([{ type: 'component.createFromNode', owner: home, nodeId: stack, name: 'Team member card' }], 'Create component');
st = await snapshot();
const teamCard = Object.values(st.components).find((d) => d.owner === 'project' && d.name === 'Team member card');
if (!teamCard) throw new Error('the managed component was not created');
const placed = await apply(
  [
    { type: 'node.insert', owner: about, parentId: null, definitionId: teamCard.id },
    { type: 'node.insert', owner: about, parentId: null, definitionId: teamCard.id }
  ],
  'Insert Team member card'
);
try {
  await apply([{ type: 'component.makeUnique', owner: about, nodeId: placed[1].nodeId, name: 'Team member card (dark)' }], 'Make unique');
} catch (e) {
  console.log('copy not made:', String(e).slice(0, 200));
}

// A testimonial band made from a section on Contact, marked as the AI's below.
const [{ nodeId: quoteSection }] = await apply(
  [{ type: 'node.insert', owner: contact, parentId: null, componentId: 'layout.section' }],
  'Insert Section'
);
const [{ nodeId: quoteStack }] = await apply(
  [{ type: 'node.insert', owner: contact, parentId: quoteSection, slot: 'content', primitive: 'stack' }],
  'Insert Stack'
);
await apply(
  [
    {
      type: 'node.insert',
      owner: contact,
      parentId: quoteStack,
      primitive: 'paragraph',
      text: '“They listened, then built exactly the studio we had in mind.”'
    },
    { type: 'node.insert', owner: contact, parentId: quoteStack, primitive: 'heading', text: 'Priya and Tom, Westshore' }
  ],
  'Fill quote'
);
await apply(
  [{ type: 'component.createFromNode', owner: contact, nodeId: quoteStack, name: 'Client testimonial strip' }],
  'Create component'
);

// A code component in the shared footer, with a long name (Developer mode only to make it; off again for the captures).
await openAppSettings(win);
await win.getByRole('switch', { name: 'Developer mode' }).click();
await pause(200);
await win.keyboard.press('Escape');
await pause(400);
// A copy of a theme section (code, so in Developer mode), kept in the project, placed nowhere yet: its theme card says the author has a version.
const hero =
  Object.values(st.components).find((d) => d.owner === 'theme' && d.componentId === 'hero.split') ??
  Object.values(st.components).find((d) => d.owner === 'theme' && d.category === 'hero');
if (hero)
  try {
    await apply([{ type: 'component.fork', definitionId: hero.id }], `Make ${hero.name} a project component`);
  } catch (e) {
    console.log('section copy not made:', String(e).slice(0, 200));
  }

const source =
  '<section class="w"><h2>The monthly letter</h2><p>New projects, quiet studios and the odd floor plan.</p><form><input placeholder="Email address" /><button>Sign up</button></form></section>\n<style>.w{padding:2rem;text-align:center}form{display:flex;gap:.5rem;justify-content:center}</style>\n';
await apply(
  [
    {
      type: 'component.createCode',
      name: 'Newsletter signup with monthly archive link',
      description: 'Collects an email address for the monthly letter.',
      source
    }
  ],
  'Create newsletter'
);
st = await snapshot();
const newsletter = Object.values(st.components).find((d) => d.owner === 'project' && d.name.startsWith('Newsletter signup'));
try {
  await apply(
    [{ type: 'node.insert', owner: { kind: 'shell', id: 'footer' }, parentId: null, definitionId: newsletter.id }],
    'Insert newsletter'
  );
} catch (e) {
  console.log('footer placement not made:', String(e).slice(0, 200));
}
await openAppSettings(win);
await win.getByRole('switch', { name: 'Developer mode' }).click();
await pause(200);
await win.keyboard.press('Escape');
await pause(400);

// The testimonial strip as the AI made it: its provenance on disk, as an AI run records it, picked up as an outside edit.
{
  const s = await snap();
  const strip = Object.values(s.state.components).find((d) => d.owner === 'project' && d.name === 'Client testimonial strip');
  const folder = join(s.dir, 'siteorigin', 'components');
  try {
    const file = readdirSync(folder)
      .map((name) => join(folder, name, 'component.json'))
      .find((f) => {
        try {
          return JSON.parse(readFileSync(f, 'utf8')).id === strip.id;
        } catch {
          return false;
        }
      });
    if (!file) throw new Error(`no component.json for ${strip.id} under ${folder}`);
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    doc.provenance = { ...(doc.provenance ?? {}), createdBy: 'ai' };
    writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
    await win.waitForFunction(
      async (id) => (await window.builder.project.snapshot()).state.components[id]?.provenance?.createdBy === 'ai',
      strip.id,
      { timeout: 15000, polling: 300 }
    );
  } catch (e) {
    console.log('AI provenance not set:', String(e).slice(0, 200));
  }
}

// One saved to the personal library, listed under Saved across projects.
{
  const s = await snap();
  try {
    await win.evaluate(([id, key]) => window.builder.project.saveComponentToLibrary(id, key), [teamCard.id, s.workspaceKey]);
  } catch (e) {
    console.log('not saved to the library:', String(e).slice(0, 200));
  }
}

// Leave the page unselected, the tab open at its top.
await win.keyboard.press('Escape');
await win.keyboard.press('Escape');
await rail('Pages').click();
await pause(300);
await openTab();
await scrollPanel(0);
await card('Team member card').waitFor({ timeout: 15000 });
st = await snapshot();
console.log(
  'own:',
  Object.values(st.components)
    .filter((d) => d.owner === 'project' && d.category !== 'shell')
    .map((d) => d.name)
    .join(' | ')
);

// ---- Rest: the tab at its top, then further down ----
await shot('rest', '.cmp-group[data-group="own"] .cmp-card');
await scrollTo('.cmp-group[data-group="theme"]');
await shot('theme-list', '.cmp-group[data-group="theme"] .cmp-card', ['light']);
await scrollPanel('end');
await shot('end', '.cmp-group:last-child .cmp-section-toggle', ['light']);
// The theme's name in its pinned heading goes to the rest of its catalogue; a category opened lists its components.
await scrollPanel(0);
await panel.locator('.cmp-source-jump').click();
await pause(300);
await shot('catalogue', '[data-cmp-more]', THEMES);
await panel.locator('.cmp-section-toggle').first().click();
await pause(400);
await shot('category-open', '.cmp-section[data-open] .cmp-card[data-source="catalog"]', THEMES);
await panel.locator('.cmp-section-toggle').first().click();
await pause(200);
await scrollPanel(0);

// ---- Choosing a card by keyboard: Tab into the list, Down to the next; its places show under it ----
await panel.getByRole('searchbox', { name: 'Search components' }).focus();
await win.keyboard.press('Tab');
await pause(100);
// Past the filters to the list's one tab stop (however many buttons the filters are).
for (let i = 0; i < 12; i++) {
  if (await win.evaluate(() => !!document.activeElement?.closest('.cmp-card, .cmp-section-toggle'))) break;
  await win.keyboard.press('Tab');
  await pause(60);
}
// The list's stop stays on a category row the keyboard (or a click) last left it on: Home goes to the first card.
if (await win.evaluate(() => !!document.activeElement?.closest('.cmp-section-toggle'))) {
  await win.keyboard.press('Home');
  await pause(200);
}
await shot('focus', '.cmp-card:focus-visible', ['light'], { keepPointer: false });
await win.keyboard.press('ArrowDown');
await pause(400);
await shot('selected', '.cmp-row[data-selected] .cmp-places', THEMES);

// ---- The actions over a card, under the pointer ----
await win.keyboard.press('Home');
await pause(200);
await scrollPanel(0);
await lineOf('Client testimonial strip').hover();
await pause(500);
await shot('hover', '.cmp-line:hover .cmp-acts', ['light'], { keepPointer: true });

// ---- Its menu ----
await panel.getByRole('button', { name: 'More for Team member card', exact: true }).first().click({ force: true });
await pause(400);
await shot('menu', '[role="menu"]', THEMES);
await win.keyboard.press('Escape');
await pause(250);

// ---- Copy: a theme component the author has a version of asks which; then the copied state in the header ----
if (hero) {
  await search(hero.name);
  const themeRow = panel
    .locator('.cmp-group[data-group="theme"] .cmp-row', {
      has: win.locator('.cmp-card strong', { hasText: new RegExp(`^${esc(hero.name)}$`) })
    })
    .first();
  await themeRow.hover();
  await pause(400);
  await themeRow.getByRole('button', { name: `Copy ${hero.name}`, exact: true }).click({ force: true });
  await pause(400);
  if (
    await win
      .locator('[role="menu"]')
      .isVisible()
      .catch(() => false)
  ) {
    await shot('copy-choose', '[role="menu"]', ['light'], { keepPointer: true });
    await win.keyboard.press('Escape');
    await pause(250);
  } else console.log('note: Copy on the theme hero did not ask which');
  await search('');
}
await card('Team member card').focus();
await win.keyboard.press(`${MOD}+c`);
await pause(600);
await shot('copied', '.cmp-copied', THEMES);

// ---- Search ----
await search('card');
await shot('search', '.cmp-card', ['light']);
await search('gazebo');
await shot('search-none', '.cmp-empty[data-empty="search"]', ['light', 'dark']);
await search('');
// The theme's components, found by its name: each category's matches under a plain heading.
await search((await snap()).state.site.themeId === 'foundation' ? 'Foundation' : 'theme');
await shot('search-theme', '.cmp-group[data-group="theme"] h5.cmp-section-head', ['light']);
await search('');

// ---- Filters: Unused (what the site has and places nowhere) ----
await panel.locator('.cmp-show select').selectOption('unused');
await pause(300);
await scrollPanel(0);
await shot('filter-unused', '.cmp-show select.active', ['light']);
await panel.locator('.cmp-show select').selectOption('all');
await pause(200);
await scrollPanel(0);

// ---- A theme component the site hasn't placed, opened read-only over the canvas ----
// A category opened (one a card chosen in it already opened stays so), for one of the catalogue's cards.
const firstCategory = panel.locator('.cmp-section-toggle').first();
if ((await firstCategory.getAttribute('aria-expanded')) !== 'true') await firstCategory.click();
await pause(300);
const catalogue = panel.locator('.cmp-card[data-source="catalog"]').first();
await catalogue.scrollIntoViewIfNeeded();
await catalogue.click();
await win.getByTestId('component-preview').waitFor();
await win
  .waitForFunction(() => !document.querySelector('.cmp-preview-state'), null, { timeout: 30000 })
  .catch(() => console.log('note: the preview still shows a state card'));
await pause(800);
await shot('preview', '[data-testid="component-preview"] iframe', THEMES, { full: true });
// An installed theme component the site uses, for its "where" line.
await win.keyboard.press('Escape');
await pause(400);
await scrollPanel(0);
const usedTheme = panel.locator('.cmp-group[data-group="theme"] .cmp-card[data-source="theme"]').first();
await usedTheme.scrollIntoViewIfNeeded();
await usedTheme.click();
await win.getByTestId('component-preview').waitFor();
await win
  .waitForFunction(() => !document.querySelector('.cmp-preview-state'), null, { timeout: 30000 })
  .catch(() => console.log('note: the preview still shows a state card'));
await pause(800);
await shot('preview-used', '[data-testid="component-preview"] iframe', ['light'], { full: true });
await win.keyboard.press('Escape');
await pause(400);

// ---- One of the author's own, opened in Component Studio beside the list ----
await scrollPanel(0);
await card('Team member card').click();
await win.locator('.mode-band-done').waitFor({ timeout: 20000 });
await pause(2500);
await shot('studio', '.mode-band-done', ['light'], { full: true });
await win.locator('.mode-band-done').click();
await pause(800);

// ---- The narrowest sidebar the divider allows (last: the width is not put back) ----
const divider = win.locator('.seam.left .resizer');
const sideWidth = async () => (await win.locator('.side-panel').boundingBox())?.width ?? 0;
await divider.focus();
for (let presses = 0; presses < 24; presses++) {
  const before = await sideWidth();
  await win.keyboard.press('ArrowLeft');
  await pause(60);
  if ((await sideWidth()) >= before) break;
}
await win.mouse.move(900, 6);
await pause(300);
await openTab();
await scrollPanel(0);
await shot('narrow', '.cmp-group[data-group="own"] .cmp-card', ['light']);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.startsWith('components-') && f.endsWith('.png')).length;
console.log(`components tab capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
