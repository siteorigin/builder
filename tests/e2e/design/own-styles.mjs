// Design capture for Elements with their own styles, the overview under the author's own styles in Site styles →
// Yours (OwnStyleList.tsx, #4083, #5944). Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/own-styles.mjs
//
// Drives the real (built) app. First a business site with a few changes, then a portfolio built through the same
// project:apply channel the editor uses: named site colours, a Project feature design with tone, photo shape and
// spacing looks placed on three pages, changes made on those pages at other screen sizes, and literal values. Writes
// `{state}--{theme}.png`, the dock alone at 2x (the jump into the Inspector as the whole window). Every capture is
// checked on screen after it settles, and a state that did not render throws instead of writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { showRightPanel, showStylesSection } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('own styles capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'own-styles');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-own-')));
const THEMES = ['light', 'dark'];
const PANEL = '#dock-panel-styles';
// The scroller shown: each of Site styles' sections scrolls on its own, and only the open one is drawn.
const SCROLLER = `${PANEL} .ss-section:not([hidden]) > .panel-body`;
const LIST = `${PANEL} .ss-own`;

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
// A laptop's height, as the issue was captured at.
await win.setViewportSize({ width: 1280, height: 800 });
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const setTheme = async (theme) => {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await pause(250);
};

/** Capture `state` per theme: the dock alone, or the whole window when `whole` is set. `keep` leaves the pointer and focus. */
async function shot(state, check, { themes = THEMES, before, keep = false, whole = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (before) await before();
    if (!keep) await win.mouse.move(2, 400);
    await pause(200);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    // Captured through CDP so the 2x device scale holds (Playwright's own screenshot renders at 1x here).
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
  }
  await setTheme('light');
}

const scrollTo = (top) => win.evaluate(([sel, t]) => (document.querySelector(sel).scrollTop = t), [SCROLLER, top]);
/** Scroll the panel so `sel` sits `offset` pixels below its top edge. */
const scrollToEl = async (sel, offset = 60) => {
  const top = await win.evaluate(
    ([s, scr, o]) => {
      const el = document.querySelector(s);
      if (!el) throw new Error(`nothing matches ${s}`);
      const box = document.querySelector(scr);
      return el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o;
    },
    [sel, SCROLLER, offset]
  );
  await scrollTo(Math.max(0, top));
};
// A style rule left without a size is for every size.
const sized = (op) => (op.type === 'node.setStyle' && !op.scope ? { ...op, scope: 'base' } : op);
const apply = (operations, label) =>
  win.evaluate(
    async ([ops, l]) => {
      const r = await window.builder.project.apply({ operations: ops, label: l });
      if (!r?.ok) throw new Error(`${l}: ${JSON.stringify(r?.error)}`);
      return r.results;
    },
    [operations.map(sized), label]
  );
const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const openYours = async () => {
  await showStylesSection(win, 'tok-custom');
  await pause(600);
};
const blur = () => win.evaluate(() => document.activeElement?.blur());

// ---- A business site, open in the editor ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Forma Editions', parentDir: dir, starter: 'business', sampleImages: false }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await pause(1500);

let s = await snapshot();
const homeId = s.site.homePageId;
const home = { kind: 'page', id: homeId };
// The starter's pages are placed sections: the second one is styled where it is placed.
const section = s.pages[homeId].nodes[s.pages[homeId].rootIds[1] ?? s.pages[homeId].rootIds[0]];
if (section?.kind !== 'instance') throw new Error('the business starter has no placed section to change');
// A note of the page's own, a heading and a paragraph in a stack, under the first section.
const [note] = await apply([{ type: 'node.insert', owner: home, parentId: null, index: 1, primitive: 'stack' }], 'A note on Home');
const [noteHeading] = await apply([{ type: 'node.insert', owner: home, parentId: note.nodeId, primitive: 'heading' }], 'Its heading');
const [notePara] = await apply([{ type: 'node.insert', owner: home, parentId: note.nodeId, primitive: 'paragraph' }], 'Its paragraph');

// ---- A few changes: a named colour, a literal size, one at a phone's width ----
await apply(
  [
    { type: 'node.setStyle', owner: home, nodeId: noteHeading.nodeId, property: 'color', value: { token: 'color.brand' } },
    { type: 'node.setStyle', owner: home, nodeId: notePara.nodeId, property: 'fontSize', value: '1.125rem' },
    { type: 'node.setStyle', owner: home, nodeId: section.id, scope: 'phone', property: 'paddingBlock', value: '40px' }
  ],
  'Design capture: a few changes'
);
await pause(900);
await showRightPanel(win, 'styles');
await pause(600);
await openYours();
await blur();
await shot('few', LIST, { before: () => scrollToEl(LIST, 20) });

// ---- A portfolio: named colours, a Project feature with looks, placed on three pages ----
const tok = await apply(
  [
    { type: 'token.create', group: 'color', label: 'Midnight blue', value: '#16223d' },
    { type: 'token.create', group: 'color', label: 'Terracotta', value: '#b4532a' },
    { type: 'token.create', group: 'space', label: 'Editorial gap', value: '28px' },
    { type: 'token.create', group: 'radius', label: 'Project corners', value: '14px' }
  ],
  'Design capture: personal styles'
);
const [midnight, terracotta, gapTok, corners] = tok.map((r) => r.tokenId);
if (!midnight || !terracotta || !gapTok || !corners) throw new Error(`token.create returned no ids: ${JSON.stringify(tok)}`);

const [made] = await apply(
  [
    {
      type: 'component.upsert',
      name: 'Project feature',
      category: 'content',
      properties: {
        photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } },
        kind: { type: 'string', label: 'Project type', default: 'Residential interiors' },
        title: { type: 'string', label: 'Project title', default: 'The Old Mill' },
        description: { type: 'string', label: 'Description', default: 'A reading room in the heart of the old house.' }
      },
      nodes: [
        {
          kind: 'element',
          id: 'root',
          name: 'Project feature',
          tag: 'article',
          children: ['photo', 'kind', 'title', 'description'],
          styles: {
            layout: 'grid',
            background: '#f3efe6',
            color: '#1d1b18',
            paddingInline: '32px',
            paddingBlock: '48px',
            gap: { token: gapTok },
            maxWidth: '960px',
            marginInline: 'auto'
          }
        },
        {
          kind: 'image',
          id: 'photo',
          name: 'Project photograph',
          image: { $prop: 'photo' },
          styles: { aspectRatio: '4 / 3', objectFit: 'cover', width: '100%', radius: { token: corners } }
        },
        {
          kind: 'text',
          id: 'kind',
          name: 'Project type',
          tag: 'p',
          text: { $prop: 'kind' },
          styles: { fontSize: '0.75rem', letterSpacing: '0.08em' }
        },
        { kind: 'text', id: 'title', name: 'Project title', tag: 'h2', text: { $prop: 'title' }, styles: { fontSize: '2rem' } },
        {
          kind: 'text',
          id: 'description',
          name: 'Description',
          tag: 'p',
          text: { $prop: 'description' },
          styles: { fontSize: '0.9375rem' }
        }
      ],
      parts: {
        photo: { nodeId: 'photo', label: 'Project photograph' },
        title: { nodeId: 'title', label: 'Project title' }
      },
      variantAxes: {
        tone: {
          label: 'Color scheme',
          default: 'linen',
          options: {
            linen: { label: 'Linen' },
            midnight: { label: 'Midnight blue', styles: { root: { background: { token: midnight }, color: '#f7f4ee' } } },
            terracotta: { label: 'Terracotta', styles: { root: { background: { token: terracotta }, color: '#fff8f2' } } }
          }
        },
        shape: {
          label: 'Photo shape',
          default: 'standard',
          options: {
            standard: { label: 'Standard' },
            panoramic: { label: 'Panoramic', styles: { photo: { aspectRatio: '21 / 9' } } },
            landscape: { label: 'Landscape', styles: { photo: { aspectRatio: '3 / 2' } } },
            square: { label: 'Square', styles: { photo: { aspectRatio: '1 / 1' } } }
          }
        },
        spacing: {
          label: 'Spacing',
          default: 'regular',
          options: {
            regular: { label: 'Regular' },
            compact: { label: 'Compact', styles: { root: { paddingBlock: '24px', paddingInline: '20px', gap: '16px' } } },
            spacious: { label: 'Spacious', styles: { root: { paddingBlock: '96px', paddingInline: '48px', gap: '40px' } } }
          }
        }
      }
    }
  ],
  'Design capture: Project feature'
);
const defId = made.definitionId;
if (!defId) throw new Error(`component.upsert returned no definitionId: ${JSON.stringify(made)}`);

const pages = await apply(
  [
    { type: 'page.create', title: 'Work', route: '/work' },
    { type: 'page.create', title: 'Process', route: '/process' }
  ],
  'Design capture: Work and Process'
);
const work = { kind: 'page', id: pages[0].pageId };
const process_ = { kind: 'page', id: pages[1].pageId };
if (!work.id || !process_.id) throw new Error(`page.create returned no ids: ${JSON.stringify(pages)}`);

const [onHome] = await apply([{ type: 'node.insert', owner: home, parentId: null, index: 1, definitionId: defId }], 'Place on Home');
const [onWork] = await apply([{ type: 'node.insert', owner: work, parentId: null, index: 0, definitionId: defId }], 'Place on Work');
const [onProcess] = await apply(
  [{ type: 'node.insert', owner: process_, parentId: null, index: 0, definitionId: defId }],
  'Place on Process'
);
const [grid] = await apply([{ type: 'node.insert', owner: work, parentId: null, index: 0, primitive: 'grid' }], 'A grid on Work');
const [workHeading] = await apply([{ type: 'node.insert', owner: work, parentId: grid.nodeId, primitive: 'heading' }], 'A heading on Work');
const [workText] = await apply(
  [{ type: 'node.insert', owner: work, parentId: grid.nodeId, primitive: 'paragraph' }],
  'A paragraph on Work'
);

await apply(
  [
    { type: 'instance.setVariant', owner: home, nodeId: onHome.nodeId, axis: 'shape', variant: 'landscape' },
    { type: 'instance.setVariant', owner: work, nodeId: onWork.nodeId, axis: 'tone', variant: 'midnight' },
    { type: 'instance.setVariant', owner: work, nodeId: onWork.nodeId, axis: 'shape', variant: 'panoramic' },
    { type: 'instance.setVariant', owner: process_, nodeId: onProcess.nodeId, axis: 'shape', variant: 'square' },
    { type: 'instance.setVariant', owner: process_, nodeId: onProcess.nodeId, axis: 'spacing', variant: 'compact' },
    // In the design: its whole at a smaller size too, beside its looks' values of the same property.
    {
      type: 'node.setStyle',
      owner: { kind: 'component', id: defId },
      nodeId: 'root',
      scope: 'phone',
      property: 'paddingBlock',
      value: '32px'
    },
    // On a page: the placement itself, one of its parts, and at other screen sizes.
    { type: 'node.setStyle', owner: home, nodeId: onHome.nodeId, scope: 'phone', property: 'paddingBlock', value: '24px' },
    { type: 'node.setStyle', owner: home, nodeId: onHome.nodeId, partId: 'title', property: 'color', value: { token: terracotta } },
    {
      type: 'node.setStyle',
      owner: process_,
      nodeId: onProcess.nodeId,
      partId: 'photo',
      scope: 'tablet',
      property: 'aspectRatio',
      value: '4 / 5'
    },
    // A grid of the page's own, with column sizes per size and named areas its children take.
    { type: 'node.setStyle', owner: work, nodeId: grid.nodeId, property: 'gridTemplate', value: '2fr 1fr' },
    { type: 'node.setStyle', owner: work, nodeId: grid.nodeId, scope: 'tablet', property: 'gridTemplate', value: '1fr 1fr' },
    { type: 'node.setStyle', owner: work, nodeId: grid.nodeId, scope: 'phone', property: 'gridTemplate', value: '1fr' },
    { type: 'node.setStyle', owner: work, nodeId: grid.nodeId, property: 'gap', value: { token: gapTok } },
    { type: 'node.setStyle', owner: work, nodeId: workHeading.nodeId, property: 'color', value: { token: midnight } },
    { type: 'node.setStyle', owner: work, nodeId: workHeading.nodeId, scope: 'phone', property: 'fontSize', value: '1.75rem' },
    { type: 'node.setStyle', owner: work, nodeId: workText.nodeId, property: 'maxWidth', value: '62ch' },
    // A long size tag: a container width in a state, beside a value.
    {
      type: 'node.setStyle',
      owner: work,
      nodeId: workText.nodeId,
      scope: 'cq-narrow',
      state: 'hover',
      property: 'color',
      value: { token: terracotta }
    }
  ],
  'Design capture: page changes'
);
await pause(1500);
// Back to Home, where the editor started.
await win.evaluate((id) => window.builder.project.snapshot().then(() => id), homeId);

await showRightPanel(win, 'styles');
await openYours();
await blur();
// The rhythm from Your styles into the overview.
await shot('many-top', LIST, { before: () => scrollToEl(LIST, 260) });
// The shared design: its own styling and its looks, compared.
await shot('many-design', LIST, { before: () => scrollToEl(`${LIST} [data-own-owner="component:${defId}"]`, 40) });
// The photograph's shapes: which have a fixed ratio, and what it is.
const PHOTO = () => scrollToEl(`${LIST} [data-own-owner="component:${defId}"] [data-own-node="photo"]`, 40);
await shot('many-shapes', LIST, { themes: ['light'], before: PHOTO });
// The pages: placements' own changes, breakpoints, a grid of the page's own.
await shot('many-pages', LIST, { before: () => scrollToEl(`${LIST} [data-own-owner="page:${work.id}"]`, 40) });

// ---- Keyboard: the list reached and walked by Tab ----
await PHOTO();
// Tab from the control before the photograph's first, so the ring shows as the keyboard brings it.
await win.locator(`${LIST} [data-own-owner="component:${defId}"] [data-own-node="photo"] button`).first().focus();
await win.keyboard.press('Shift+Tab');
await win.keyboard.press('Tab');
await shot('keyboard', `${LIST} :focus-visible`, { themes: ['light'], keep: true });

// ---- The jump: Landscape's ratio, opened in Component Studio, and the way back ----
await blur();
await PHOTO();
const landscape = win.locator(`${LIST} button`, { hasText: /Landscape/ }).first();
await landscape.scrollIntoViewIfNeeded();
await landscape.click();
await win.locator('.mode-band').filter({ hasText: 'Project feature in Component Studio' }).waitFor({ timeout: 30000 });
await pause(1800);
await shot('jump', '.mode-band', { themes: ['light'], whole: true, keep: true });
await showRightPanel(win, 'styles');
await pause(800);
await shot('return', LIST, { themes: ['light'], keep: true });

await app.close();
if (errors.length) throw new Error(`page errors during capture:\n${errors.join('\n')}`);
console.log(`own styles capture: ${written.length} images in ${OUT}`);
