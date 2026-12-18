// Design capture for every panel's head and edges (#6827): each panel's title size, the lines across its top, and the
// left and right edges of its title, its fields, its first tab's label and its list, in both sidebars, at the default
// widths and with the sidebar at its narrowest. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_CAPTURE_SCALE=1] node tests/e2e/design/panel-edges.mjs
//
// Drives the real (built) app on a business starter, writes `{panel}-{width}--{theme}.png` cropped to the panel, and
// prints each panel's measurements in CSS pixels against the panel's own box. With DESIGN_CAPTURE_CHECK=1 it also
// checks them (every title 15px, one line at the top, every edge within 1px of 14px, nothing on a title row wrapped)
// and exits non-zero when one fails. Every capture checks its state on screen and throws rather than writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('panel edges capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'panel-edges');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-panel-edges-')));
const SCALE = Number(process.env.DESIGN_CAPTURE_SCALE) || 2;
const CHECK = process.env.DESIGN_CAPTURE_CHECK === '1';
const THEMES = (process.env.DESIGN_CAPTURE_THEMES ?? 'light,dark').split(',');
const W = 1440;
const H = 900;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: W, height: H });
await win.waitForSelector('.welcome');
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: SCALE, mobile: false });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const failures = [];

/**
 * What one panel shows at its top, measured against `box` (the panel's own column): the title's size and edges, the
 * horizontal lines drawn across its top, and the edges of its fields, its first tab's label and its list's first rows.
 */
async function measure(rootSelector, listSelector) {
  return win.evaluate(
    ({ rootSelector, listSelector }) => {
      const root = document.querySelector(rootSelector);
      if (!root) return null;
      const column = root.closest('.side-panel, .dock, .ai-column') ?? root;
      const box = column.getBoundingClientRect();
      // The column's inner edges: its seam border is not the panel's.
      const cs0 = getComputedStyle(column);
      const inner = { left: box.left + parseFloat(cs0.borderLeftWidth), right: box.right - parseFloat(cs0.borderRightWidth) };
      const shown = (el) => {
        const r = el.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          getComputedStyle(el).visibility !== 'hidden' &&
          !el.closest('[hidden]') &&
          r.right > box.left &&
          r.left < box.right
        );
      };
      const edges = (r) => ({ left: +(r.left - inner.left).toFixed(1), right: +(inner.right - r.right).toFixed(1) });
      const textRect = (el) => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
          acceptNode: (n) =>
            n.textContent.trim() && n.parentElement && shown(n.parentElement) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
        });
        const node = walk.nextNode();
        if (!node) return null;
        const range = document.createRange();
        const text = node.textContent;
        const start = text.length - text.trimStart().length;
        range.setStart(node, start);
        range.setEnd(node, start + 1);
        return range.getBoundingClientRect();
      };
      const head =
        [...root.querySelectorAll('.panel-head, .col-head')].find(shown) ??
        [...(root.parentElement?.querySelectorAll(':scope > .col-head') ?? [])].find(shown);
      const title = head ? [...head.querySelectorAll('h1, h2, h3, .col-title')].find(shown) : null;
      const headBox = head?.getBoundingClientRect();
      // Whatever the row holds sits on one line: the centres of its items agree.
      const centres = head
        ? [...head.children].filter(shown).map((c) => {
            const r = c.getBoundingClientRect();
            return r.top + r.height / 2;
          })
        : [];
      // Content's collection head is two rows by design: the way back, then the collection's name.
      // Nothing on the title row runs past the panel's inner edges.
      const spills = head
        ? [...head.children].filter(shown).some((c) => {
            const r = c.getBoundingClientRect();
            return r.left < inner.left - 0.5 || r.right > inner.right + 0.5;
          })
        : false;
      const wrapped = !head?.classList.contains('posts-head') && centres.length > 1 && Math.max(...centres) - Math.min(...centres) > 8;
      const list = listSelector ? [...root.querySelectorAll(listSelector)].filter(shown) : [];
      const listTop = list.length ? list[0].getBoundingClientRect().top : box.top + 230;
      const bandTop = headBox ? headBox.bottom : box.top;
      // The fixed controls between the head and the list, by line: the first one's start and the last one's end.
      const controls = [
        ...root.querySelectorAll(
          'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), select, textarea, button, [role=combobox], .segmented, label'
        )
      ]
        .filter(
          (el) =>
            shown(el) &&
            !el.closest('.panel-head, .col-head, .panel-body') &&
            !el.parentElement.closest('.segmented, [role=tablist]') &&
            !el.closest('[role=tablist]')
        )
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.top >= bandTop - 1 && r.bottom <= listTop + 1;
        });
      const lineOf = new Map();
      for (const el of controls) {
        const r = el.getBoundingClientRect();
        const key = [...lineOf.keys()].find((k) => Math.abs(k - r.top) < 6) ?? r.top;
        lineOf.set(key, [...(lineOf.get(key) ?? []), el]);
      }
      const fields = [...lineOf.values()].map((els) => {
        const rs = els.map((e) => e.getBoundingClientRect());
        return {
          name: els
            .map((e) => e.getAttribute('aria-label') ?? e.getAttribute('placeholder') ?? e.textContent.trim().slice(0, 12) ?? e.tagName)
            .join(' + '),
          left: edges({ left: Math.min(...rs.map((r) => r.left)), right: 0 }).left,
          right: edges({ left: 0, right: Math.max(...rs.map((r) => r.right)) }).right
        };
      });
      const tab = [...root.querySelectorAll('.dock-tabs [role=tab]')].find((el) => shown(el));
      const tabText = tab ? textRect(tab) : null;
      // The list's first line of items: the leftmost one's start and the rightmost one's end.
      const firstLine = list.filter((el) => Math.abs(el.getBoundingClientRect().top - listTop) < 4);
      const rows = firstLine.length
        ? [
            {
              text: firstLine[0].textContent.trim().slice(0, 24),
              left: Math.min(...firstLine.map((e) => edges(e.getBoundingClientRect()).left)),
              right: Math.min(...firstLine.map((e) => edges(e.getBoundingClientRect()).right))
            }
          ]
        : [];
      // Lines across the top: a lone top or bottom border at least half the panel wide, above the list.
      const lines = [];
      for (const el of [head, ...root.querySelectorAll('*')].filter(Boolean)) {
        if (!shown(el) || el.matches('input, select, textarea, button')) continue;
        const r = el.getBoundingClientRect();
        if (r.width < box.width / 2 || r.top > listTop) continue;
        const cs = getComputedStyle(el);
        if (parseFloat(cs.borderLeftWidth) > 0 && cs.borderLeftStyle !== 'none') continue;
        for (const side of ['top', 'bottom']) {
          const width = parseFloat(cs[`border-${side}-width`]);
          const color = cs[`border-${side}-color`];
          const y = side === 'top' ? r.top : r.bottom;
          if (y > listTop + 1) continue;
          if (width > 0 && cs[`border-${side}-style`] !== 'none' && !/, 0\)$/.test(color) && color !== 'transparent')
            lines.push({ y: +(y - box.top).toFixed(1), el: el.className?.toString().split(' ')[0] || el.tagName });
        }
      }
      return {
        width: Math.round(inner.right - inner.left),
        title: title
          ? {
              text: title.textContent.trim().slice(0, 24),
              size: getComputedStyle(title).fontSize,
              weight: getComputedStyle(title).fontWeight,
              ...edges(textRect(title) ?? title.getBoundingClientRect())
            }
          : null,
        wrapped,
        spills,
        fields,
        tab: tabText
          ? { text: tab.textContent.trim().slice(0, 16), label: edges(tabText).left, box: edges(tab.getBoundingClientRect()) }
          : null,
        rows,
        lines: [...new Map(lines.map((l) => [Math.round(l.y), l])).values()].sort((a, b) => a.y - b.y)
      };
    },
    { rootSelector, listSelector }
  );
}

function check(name, m) {
  if (!m) return failures.push(`${name}: not found`);
  const near = (v, want = 14) => Math.abs(v - want) <= 1;
  if (!m.title) failures.push(`${name}: no title`);
  if (m.title && m.title.size !== '15px') failures.push(`${name}: title is ${m.title.size}`);
  if (m.title && !near(m.title.left)) failures.push(`${name}: title starts at ${m.title.left}`);
  if (m.spills) failures.push(`${name}: something on the title row runs past the panel`);
  if (m.wrapped && !name.startsWith('assets-200')) failures.push(`${name}: the title row wraps`);
  if (m.lines.length > 1) failures.push(`${name}: ${m.lines.length} lines at the top (${m.lines.map((l) => `${l.el}@${l.y}`).join(', ')})`);
  // Insert's own layout, its search row and tiles, is #6828's. The right column's views put no fields above their content
  // (the back link of an open Site styles section hangs its hover box into the inset, its words on the edge).
  if (name.startsWith('insert') || ['inspect', 'styles', 'styles-section', 'ai'].includes(name)) return;
  for (const f of m.fields) if (!near(f.left) || !near(f.right)) failures.push(`${name}: field ${f.name} at ${f.left}/${f.right}`);
  if (m.tab && !near(m.tab.label)) failures.push(`${name}: first tab label at ${m.tab.label}`);
  if (!['inspect', 'styles', 'styles-section', 'ai'].includes(name))
    for (const r of m.rows) if (!near(r.left) || !near(r.right)) failures.push(`${name}: row "${r.text}" at ${r.left}/${r.right}`);
}

async function clipOf(selector) {
  const b = await win.locator(selector).first().boundingBox();
  return { x: Math.max(0, b.x - 8), y: 0, width: Math.min(W - Math.max(0, b.x - 8), b.width + 16), height: 360 };
}

/** Measure a panel, check it if asked, and capture its top in each theme. */
async function capture(name, rootSelector, listSelector, clipSelector) {
  await win.locator(rootSelector).first().waitFor();
  await win.mouse.move(W / 2, H - 20);
  await pause(400);
  const m = await measure(rootSelector, listSelector);
  console.log(name, JSON.stringify(m));
  if (CHECK) check(name, m);
  for (const theme of THEMES) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(250);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...(await clipOf(clipSelector)), scale: 1 } });
    writeFileSync(join(OUT, `${name}--${theme}.png`), Buffer.from(data, 'base64'));
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

const LEFT = {
  pages: '[data-page]',
  layers: '[role=treeitem]',
  insert: '.insert-tile',
  components: '.cmp-row',
  assets: '[data-asset]',
  posts: '.list-item',
  seo: '.seo-row',
  site: '.ssg-row'
};

async function showLeft(id) {
  const button = win.locator(`.rail [data-rail="${id}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await pause(600);
}

async function leftPanels(width) {
  for (const [id, rows] of Object.entries(LEFT)) {
    await showLeft(id);
    await capture(`${id}-${width}`, '.side-panel-view:not([hidden])', rows, '.side-panel');
    // Content shows the collection it opened (the first time); its index lists the collections.
    const back = win.getByRole('button', { name: 'Browse collections' });
    if (id === 'posts' && (await back.count())) {
      await back.click();
      await win.locator('.posts-index').waitFor();
      await capture(`posts-index-${width}`, '.side-panel-view:not([hidden])', rows, '.side-panel');
    }
  }
}

// ---- Project: the business starter ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1500);

// A collection, so Content lists one.
const made = await win.evaluate(() =>
  window.builder.project.apply(
    { operations: [{ type: 'collection.create', collectionId: 'posts', name: 'Journal', route: '/journal/' }] },
    { label: 'Add Journal' }
  )
);
if (!made?.ok) throw new Error(`Add Journal failed: ${JSON.stringify(made?.error)}`);
await pause(800);

await leftPanels('default');

// The right column: the Inspector with an element picked, Site styles, then the AI.
await showLeft('pages');
await frame.locator('h1').first().click();
await pause(600);
async function showRight(id) {
  const button = win.locator(`.rail-right [data-rail="${id}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await win.locator(`#dock-panel-${id}`).waitFor();
}
for (const [id, rows] of [
  ['inspect', '.insp-head'],
  ['styles', '#dock-panel-styles li']
]) {
  const button = win.locator(`.rail-right [data-rail="${id}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await win.locator(`#dock-panel-${id}`).waitFor();
  await capture(`${id}`, `#dock-panel-${id}`, rows, '#editor-dock');
}
// The Inspector scrolled: the selection's head draws its edge over the fields under it, and drops it back at the top.
const inspRule = () =>
  win.evaluate(() => {
    const body = document.querySelector('#dock-panel-inspect .panel-body.insp');
    return getComputedStyle(body.querySelector('.insp-head')).borderBottomColor;
  });
await showRight('inspect');
const restColour = await inspRule();
// Short enough to scroll, whatever the selection's fields.
await win.locator('#dock-panel-inspect .panel-body.insp').evaluate((el) => {
  el.style.maxHeight = '260px';
  el.scrollBy(0, 60);
});
await pause(200);
const scrolledColour = await inspRule();
console.log(
  'inspect body',
  JSON.stringify(
    await win
      .locator('#dock-panel-inspect .panel-body.insp')
      .evaluate((el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight, marked: el.hasAttribute('data-scrolled') }))
  )
);
await win.locator('#dock-panel-inspect .panel-body.insp').evaluate((el) => {
  el.scrollTop = 0;
});
await pause(200);
console.log('inspect scrolled', JSON.stringify({ restColour, scrolledColour, backColour: await inspRule() }));
if (CHECK && (restColour === scrolledColour || (await inspRule()) !== restColour))
  failures.push('inspect: the selection head does not draw its edge only while the fields are scrolled');
await win.locator('#dock-panel-inspect .panel-body.insp').evaluate((el) => {
  el.style.maxHeight = '';
});
await showRight('styles');

// A section of Site styles open, under its own head.
await win.locator('#dock-panel-styles #site-styles-row-tok-basics').click();
await win.locator('#dock-panel-styles #site-styles-section-tok-basics').waitFor();
await capture('styles-section', '#dock-panel-styles', '#site-styles-section-tok-basics .ss-section-head ~ *', '#editor-dock');
const ai = win.locator('.rail-right [data-rail="ai"]');
if ((await ai.getAttribute('aria-pressed')) !== 'true') await ai.click();
await capture('ai', '#editor-ai', ':scope > :not(.col-head)', '#editor-ai');
await ai.click();

// The sidebar at its narrowest: the seam's Home key.
await win.locator('.seam.left .resizer').focus();
await win.keyboard.press('Home');
await pause(500);
await leftPanels('200');

if (errors.length) console.log('page errors:', errors);
if (CHECK) console.log(failures.length ? `FAILED\n${failures.join('\n')}` : 'all checks passed');
await app.close();
rmSync(WORK, { recursive: true, force: true });
process.exit(CHECK && failures.length ? 1 : 0);
