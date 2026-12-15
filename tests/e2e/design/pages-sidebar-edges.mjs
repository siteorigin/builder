// Design capture for the edges of the Pages sidebar: the Find field against the rows under it, the Collections bar
// against the panel's edge (with the list's scrollbar gutter beside it), and the rail's pressed Pages button. Opt-in
// only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_CAPTURE_SCALE=1] node tests/e2e/design/pages-sidebar-edges.mjs
//
// Drives the real (built) app: a business starter with more pages and two collections (Journal, Projects), so the list
// scrolls and its gutter is there. Renders at Retina density by default (the edges are a pixel or two apart), writes
// `{state}--{theme}.png` cropped to the rail and sidebar, and prints each state's measured edges: the Find field's box
// against the selected row's, and the Collections bar's against the panel's. Every capture checks its state on screen
// after it settles and throws rather than writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('pages sidebar edges capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'pages-sidebar-edges');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-edges-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const SCALE = Number(process.env.DESIGN_CAPTURE_SCALE) || 2;
const W = 1440;
let H = 900;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: W, height: H });
await win.waitForSelector('.welcome');
// Playwright's own screenshots stay at 1x, so the density is set and the picture taken through CDP.
const cdp = await win.context().newCDPSession(win);
const density = () => cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: SCALE, mobile: false });
await density();
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const panel = win.locator('.side-panel-view:not([hidden])');
const body = panel.locator('.panel-body').first();

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** The rail and sidebar, plus a strip of canvas so the panel's edge reads. */
async function panelClip() {
  const box = await win.locator('.side-panel').boundingBox();
  return { x: 0, y: 0, width: Math.ceil(box.x + box.width + 16), height: H };
}

/** The edges this capture is about, in CSS pixels, relative to the sidebar's own box. */
async function edges() {
  return win.evaluate(() => {
    const side = document.querySelector('.side-panel').getBoundingClientRect();
    const view = document.querySelector('.side-panel-view:not([hidden])');
    const rel = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: +(r.left - side.left).toFixed(1), right: +(side.right - r.right).toFixed(1) };
    };
    const scroller = view.querySelector('.panel-body');
    const find = view.querySelector('.pages-find .input');
    return {
      gutter: scroller ? scroller.offsetWidth - scroller.clientWidth : null,
      find: rel(find),
      selectedRow: rel(view.querySelector('[data-page][aria-selected="true"]')),
      firstRow: rel(view.querySelector('[data-page]')),
      groupBar: rel(view.querySelector('.pages-group-toggle')),
      groupRule: rel(view.querySelector('.pages-collections')),
      collectionRow: rel(view.querySelector('.pages-collection-view')),
      // The bar's rest of the way, through the gutter: where it is drawn, against where the bar is.
      gutterBand: rel(view.querySelector('.pages-gutter-band')),
      bandOffset: (() => {
        const band = view.querySelector('.pages-gutter-band');
        const bar = view.querySelector('.pages-collections');
        return band && bar ? +(band.getBoundingClientRect().top - bar.getBoundingClientRect().top).toFixed(1) : null;
      })()
    };
  });
}

/** Capture a state; `check` must be visible at the moment of capture. */
async function shot(state, check, themes = BOTH, { keepPointer = false, hover = null } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (hover) await hover.hover();
    else if (!keepPointer) await win.mouse.move(900, H - 20);
    await pause(150);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...(await panelClip()), scale: 1 } });
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path, JSON.stringify(await edges()));
  }
  await setTheme('light');
}
const apply = async (operations, label) => {
  const r = await win.evaluate(({ operations, label }) => window.builder.project.apply({ operations }, { label }), { operations, label });
  if (!r?.ok) throw new Error(`${label} failed: ${JSON.stringify(r?.error)}`);
  return r;
};

// ---- Project: the business starter, more pages and two collections ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1500);
for (const [title, route] of [
  ['Film stills', '/reel/'],
  ['Treatment', '/treatment/'],
  ['Kiln Season transcript', '/kiln-season-transcript/'],
  ['Privacy', '/privacy/'],
  ['Search', '/search/'],
  ['Press', '/press/'],
  ['Stockists', '/stockists/']
])
  await apply([{ type: 'page.create', title, route, layoutId: 'intro' }], `Add ${title}`);
await apply(
  [
    { type: 'collection.create', collectionId: 'posts', name: 'Journal', route: '/journal/' },
    ...['Opening the studio', 'Glaze notes', 'A kiln of our own'].map((title, i) => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_post0${i}`,
      title,
      publishedAt: `2026-1${i}-01`,
      draft: false,
      body: ['A short note.']
    })),
    { type: 'collection.create', collectionId: 'projects', name: 'Projects', route: '/projects/' },
    ...['Harbour house', 'Glass room', 'Hill cabin', 'Shop fit-out'].map((title, i) => ({
      type: 'entry.create',
      collectionId: 'projects',
      entryId: `en_proj0${i}`,
      title,
      publishedAt: `2026-0${i + 1}-01`,
      draft: false,
      body: ['A project.']
    }))
  ],
  'Add the collections'
);
await pause(800);
if ((await win.locator('.rail [aria-label="Pages"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail [aria-label="Pages"]').click();
await pause(400);
if ((await body.evaluate((el) => el.scrollHeight - el.clientHeight)) < 40)
  throw new Error('the page list does not scroll; the gutter this capture is about is not there');

// Top: the head, Find and Home (the current page, its row selected), the rail's Pages pressed after a click.
await body.evaluate((el) => (el.scrollTop = 0));
await shot('top', '.pages-find');

// The page itself selected (Page settings from its menu): Home's row takes its ring, the edge Find must match.
await panel.locator('[data-page]', { hasText: 'Home' }).first().click({ button: 'right' });
await pause(300);
await win.getByRole('menuitem', { name: 'Page settings' }).click();
await pause(600);
await body.evaluate((el) => (el.scrollTop = 0));
await shot('top-ring', '.editor:not(.page-quiet) [data-page][aria-selected="true"]');

// Bottom: the list scrolled to its end, the Collections bar and its rows beside the gutter.
await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
await pause(300);
await shot('bottom', '.pages-collections');

// The bar hovered: its fill and the band beside it change together.
await shot('bottom-hover', '.pages-group-toggle:hover', BOTH, { hover: win.locator('.pages-group-toggle').first() });

// The bar part way under Find: the band is cut at the list's top edge, as the bar is. Journal's index settings open,
// so the list runs on far enough past the bar for it to scroll up there.
const indexToggle = panel.getByRole('button', { name: 'Index settings of Journal' });
await indexToggle.click();
await pause(400);
await body.evaluate((el) => {
  const bar = el.querySelector('.pages-collections');
  el.scrollTop += bar.getBoundingClientRect().top - el.getBoundingClientRect().top + 14;
});
await pause(300);
const under = await body.evaluate(
  (el) => el.querySelector('.pages-collections').getBoundingClientRect().top - el.getBoundingClientRect().top
);
if (under > -2) throw new Error(`the bar is not under Find (${under}px); refusing to write`);
await shot('bar-under-find', '.pages-collections', LIGHT);
await indexToggle.click();
await pause(400);

// Folded: the bar alone, the band still its height.
await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
await win.locator('.pages-group-toggle').first().click();
await pause(400);
await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
await pause(300);
await shot('folded', '.pages-group-toggle[aria-expanded="false"]', LIGHT);
await win.locator('.pages-group-toggle').first().click();
await pause(400);
await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
await pause(300);

// The rail's Pages button reached from the keyboard: its ring, on the pressed fill.
// A key first, so the focus that follows is keyboard focus.
await win.locator('.rail [aria-label="Layers"]').focus();
await win.keyboard.press('Shift');
await win.locator('.rail [aria-label="Pages"]').focus();
await pause(200);
await shot('rail-focus', '.rail [aria-label="Pages"]:focus-visible', BOTH, { keepPointer: true });
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());

// Finding: words in the field, its clear button, and the count under it.
await body.evaluate((el) => (el.scrollTop = 0));
await panel.locator('.pages-find .input').fill('se');
await pause(400);
await shot('finding', '.pages-find-clear', LIGHT, { keepPointer: true });
await panel.locator('.pages-find .input').fill('');
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await pause(300);

// A site with a subpage: the list keeps a chevron lane before every row, and Find starts where the rows' boxes do.
// Then a find whose matches are all top-level pages (the list drops its lane while it shows them; Find holds still).
{
  const about = await panel.locator('[data-page]', { hasText: 'About' }).first().getAttribute('data-page');
  const r = await apply(
    [{ type: 'page.create', title: 'Our team', route: '/about/our-team/', layoutId: 'intro', afterPageId: about }],
    'Add Our team'
  );
  const child = r.results?.[0]?.pageId;
  await pause(600);
  await body.evaluate((el) => (el.scrollTop = 0));
  if (!(await panel.locator('.pages-list.lane').count())) throw new Error('the list has no chevron lane; refusing to write');
  await shot('lane-top', '.pages-list.lane', BOTH);
  await panel.locator('.pages-find .input').fill('cont');
  await pause(400);
  await shot('lane-finding', '.pages-find-clear', LIGHT, { keepPointer: true });
  await panel.locator('.pages-find .input').fill('');
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await apply([{ type: 'page.remove', pageId: child }], 'Remove Our team');
  await pause(600);
}

// The narrowest sidebar: the seam's Home key (a drag misses under the density override).
const handle = win.locator('.seam.left .resizer');
if (!(await handle.count())) throw new Error('no sidebar resizer for the narrow capture');
const wide = (await win.locator('.side-panel').boundingBox()).width;
await handle.focus();
await win.keyboard.press('Home');
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await pause(400);
if ((await win.locator('.side-panel').boundingBox()).width >= wide) throw new Error('the sidebar did not narrow');
await body.evaluate((el) => (el.scrollTop = 0));
await shot('narrow-top', '.pages-find', LIGHT);
await panel.locator('.pages-find .input').focus();
await pause(200);
await shot('narrow-find-focus', '.pages-find .input:focus', LIGHT, { keepPointer: true });
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
await pause(300);
await shot('narrow-bottom', '.pages-collections', LIGHT);

// A tall window where nothing scrolls: no gutter in use, the edges must still line up.
H = 1800;
await win.setViewportSize({ width: W, height: H });
await density();
await pause(500);
await body.evaluate((el) => (el.scrollTop = 0));
if ((await body.evaluate((el) => el.scrollHeight - el.clientHeight)) > 0)
  console.log('note: the list still scrolls at 1800px; the tall capture shows the gutter in use');
await shot('tall', '.pages-collections', LIGHT);

// Something new over the list moves it without the list scrolling (a line under Find, say): the band must move with
// the bar. A 30px stand-in goes in over the list, the band is measured against the bar, and it comes out again.
await body.evaluate((el) => {
  const line = document.createElement('div');
  line.id = 'edges-probe-line';
  line.style.cssText = 'height: 30px; flex: none';
  el.parentElement.insertBefore(line, el);
});
await pause(400);
const shifted = await edges();
await win.evaluate(() => document.getElementById('edges-probe-line')?.remove());
await pause(300);
if (shifted.gutterBand && shifted.bandOffset !== 0)
  throw new Error(`the gutter band stayed behind when the list moved (${shifted.bandOffset}px off the bar)`);
console.log('moved list: band offset', shifted.bandOffset);

// Layers' own Find, for the same edge (the convention to match).
await win.locator('.rail [aria-label="Layers"]').click();
await pause(500);
const layersFind = win.locator('.side-panel-view:not([hidden]) .search');
if (await layersFind.count()) await shot('layers-top', '.side-panel-view:not([hidden]) .search', LIGHT);

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`pages sidebar edges capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
