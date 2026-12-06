// Design capture harness for the Crop and rotate dialog (Assets, #1932): a wide photo whole, cropped to a held shape
// and already edited, a tall photo, a wide one rotated a quarter, a very small picture with see-through pixels, a crop
// smaller than its handles, a handle focused from the keyboard and one mid-drag, the picture loading, missing and with
// no preview running, the dialog applying, and the dialog in a narrow window. Opt-in only, never part of
// `npm run test:e2e`:
//
//   DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/crop-rotate-dialog.mjs
//
// The real dialog is bundled with the editor's own stylesheets (styles/index.css and the dialog's CSS, through Vite as
// the app builds them) and drawn in Chromium at the window's 2x scale, with real photos served as the site preview
// would serve them. No app build is needed. Each capture is verified after it settles; a state that did not render
// throws instead of writing a wrong image. Files are named `crop-{state}--{theme}.png`, cropped to the dialog.
import { chromium } from 'playwright';
import { build } from 'vite';
import sharp from 'sharp';
import { mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('crop and rotate capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'crop-rotate-dialog');
mkdirSync(OUT, { recursive: true });
const PHOTOS = resolve('tests/fixtures/sample-photos');
const SITE = 'http://crop-capture.test';
const DEV = 'http://preview.crop-capture.test';
const src = (path) => JSON.stringify(resolve('src', path));

// ---- The dialog, bundled with the app's styles ----
const ENTRY = [
  "import * as React from 'react';",
  'const h = React.createElement;',
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import ${src('renderer/src/styles/index.css')};`,
  `import { CropRotateDialog } from ${src('renderer/src/panels/CropRotateDialog')};`,
  `import { TooltipProvider } from ${src('renderer/src/components/Tooltip')};`,
  'window.openDialog = (asset, o) => {',
  "  const root = createRoot(document.getElementById('root'));",
  '  const dialog = h(CropRotateDialog, { asset, devUrl: o.devUrl === undefined ? ' +
    JSON.stringify(DEV) +
    ' : o.devUrl, busy: !!o.busy, rebuild: !!o.rebuild,',
  '    onApply: () => {}, onLocate: o.locate ? () => new Promise(() => {}) : undefined, onClose: () => {} });',
  // Opened by a click on an opener, as Assets opens it, so focus lands as it does for a person.
  "  const Opener = () => { const [open, setOpen] = React.useState(false); return h(React.Fragment, null, h('button', { id: 'opener', onClick: () => setOpen(true) }, 'Crop and rotate'), open && dialog); };",
  '  flushSync(() => root.render(h(TooltipProvider, null, h(Opener))));',
  '};'
].join('\n');
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;
const out = await build({
  configFile: false,
  logLevel: 'silent',
  resolve: {
    alias: Object.fromEntries(
      ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
    )
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'crop-capture',
      enforce: 'pre',
      resolveId: (id) => (id === '\0entry' ? id : null),
      load: (id) => (id === '\0entry' ? ENTRY : null)
    }
  ],
  build: {
    write: false,
    minify: false,
    cssCodeSplit: false,
    rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
  }
});
const files = (Array.isArray(out) ? out[0] : out).output;
const script = files.find((o) => o.type === 'chunk')?.code;
const css = files
  .filter((o) => o.type === 'asset' && o.fileName.endsWith('.css'))
  .map((o) => String(o.source))
  .join('\n');
if (!script || !css.includes('.crop-dialog-crop') || !css.includes('.modal')) throw new Error('The dialog or its styles did not bundle');

// ---- Pictures, served at the address the dialog asks the preview for ----
const pictures = {
  'static/assets/studio.jpg': readFileSync(join(PHOTOS, 'studio.jpg')),
  'static/assets/hero.jpg': readFileSync(join(PHOTOS, 'hero.jpg')),
  // A small mark with see-through pixels, as a logo or an icon is added.
  'static/assets/mark.png': await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="32"><circle cx="16" cy="16" r="12" fill="#e4572e"/><rect x="26" y="6" width="18" height="20" rx="3" fill="#2e86ab"/></svg>'
    )
  )
    .png()
    .toBuffer()
};
const asset = (file, width, height, over = {}) => ({
  id: `a_${file}`,
  name: over.name ?? 'Studio afternoon',
  file,
  mime: file.endsWith('.png') ? 'image/png' : 'image/jpeg',
  bytes: 240_000,
  hash: '1'.repeat(64),
  width,
  height,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over
});
const wide = () => asset('static/assets/studio.jpg', 1536, 1024);
const tall = () => asset('static/assets/hero.jpg', 1024, 1280, { name: 'Founder portrait' });
const small = () => asset('static/assets/mark.png', 48, 32, { name: 'Footer mark' });
// An image already cut to 16:9 across its middle: its file is the cut, its source the photo as it was added.
const edited = () => ({
  ...asset('static/assets/studio-edit.jpg', 1536, 864),
  edit: {
    rotate: 0,
    crop: { x: 0, y: 80, width: 1536, height: 864 },
    source: { file: 'static/assets/studio.jpg', mime: 'image/jpeg', bytes: 240_000, hash: '2'.repeat(64), width: 1536, height: 1024 }
  }
});

const browser = await chromium.launch({ headless: true });
const written = [];

/** One state: a fresh page with the dialog open, `prepare` brings it to the state, `check` must hold when it is taken. */
async function shot(
  state,
  { theme = 'light', viewport = { width: 1440, height: 900 }, open, image = 'serve', prepare, check = '.crop-dialog-crop' }
) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  context.setDefaultTimeout(8_000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(`${DEV}/**`, (route) => {
    if (image === 'hold') return; // never answered: the picture stays loading
    const body = pictures['static' + new URL(route.request().url()).pathname];
    return image === 'fail' || !body
      ? route.fulfill({ status: 404, body: '' })
      : route.fulfill({ contentType: body[0] === 0x89 ? 'image/png' : 'image/jpeg', body });
  });
  await page.route(`${SITE}/**`, (route) =>
    new URL(route.request().url()).pathname === '/app.js'
      ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
      : route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html${theme === 'dark' ? ' data-appearance="dark"' : ''}><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body></html>`
        })
  );
  await page.goto(`${SITE}/`);
  await page.evaluate(([a, o]) => window.openDialog(a, o), open);
  await page.locator('#opener').click();
  await page.locator('.modal').waitFor();
  if (image === 'serve' && open[1].devUrl !== null) await page.locator('.crop-dialog-crop').waitFor();
  await page.mouse.move(2, 2);
  if (prepare) await prepare(page);
  await page.waitForTimeout(250);
  if (!(await page.locator(check).first().isVisible()))
    throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
  if (image === 'serve' && open[1].devUrl !== null) {
    const ok = await page.locator('.crop-dialog-picture img').evaluate((img) => img.complete && img.naturalWidth > 0);
    if (!ok) throw new Error(`state "${state}" (${theme}): the picture did not load; refusing to write`);
  }
  if (errors.length) throw new Error(`state "${state}" (${theme}) threw: ${errors.join('; ')}`);
  const box = await page.locator('.modal').boundingBox();
  const pad = 20;
  const clip = {
    x: Math.max(0, box.x - pad),
    y: Math.max(0, box.y - pad),
    width: Math.min(viewport.width, box.width + pad * 2),
    height: Math.min(viewport.height - Math.max(0, box.y - pad), box.height + pad * 2)
  };
  const path = join(OUT, `crop-${state}--${theme}.png`);
  await page.screenshot({ path, clip });
  written.push(path);
  console.log('wrote', path);
  await context.close();
}

const pick = (name) => (page) => page.getByRole('radio', { name, exact: true }).click();
const bothThemes = async (state, opts) => {
  for (const theme of ['light', 'dark']) await shot(state, { ...opts, theme });
};

// A wide photo, whole and free: what most opens look like.
await bothThemes('wide-whole', { open: [wide(), {}] });
// Held to 16:9 and moved down a little: the shape's direction appears, the shade covers what is cut.
await bothThemes('wide-16x9', {
  open: [wide(), {}],
  prepare: async (page) => {
    await pick('16:9')(page);
    await page.locator('.crop-dialog-crop').focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowUp');
    await page.locator('.crop-dialog-crop').blur();
  }
});
// An image already edited: it opens on its crop, with Restore original.
await shot('edited', { open: [edited(), {}] });
// A tall photo: the stage is as tall as it may be, and narrow.
await shot('tall-whole', { open: [tall(), {}] });
// A wide photo turned right and held to 4:3, tall: the turn swaps the stage's shape.
await shot('wide-turned-4x3', {
  open: [wide(), {}],
  prepare: async (page) => {
    await page.getByRole('button', { name: 'Rotate right', exact: true }).click();
    await pick('3:4')(page);
  }
});
// A very small picture with see-through pixels, its crop pulled in from a corner.
await shot('small', {
  open: [small(), {}],
  prepare: async (page) => {
    await page.locator('.crop-dialog-handle.h-se').focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
    await page.locator('.crop-dialog-handle.h-se').blur();
  }
});
// A crop set to 40 × 40 in the fields: smaller than its handles, so the corners sit outside it.
await shot('tiny-crop', {
  open: [wide(), {}],
  prepare: async (page) => {
    for (const [name, value] of [
      ['Width in pixels', '40'],
      ['Height in pixels', '40'],
      ['Left, in pixels from the picture’s left edge', '700'],
      ['Top, in pixels from the picture’s top edge', '420']
    ]) {
      await page.getByRole('spinbutton', { name }).fill(value);
      await page.keyboard.press('Enter');
    }
    await page.locator('.crop-dialog-crop').focus();
  },
  check: '.crop-dialog-crop.tight'
});
// A corner focused from the keyboard.
await shot('handle-focus', {
  open: [wide(), {}],
  prepare: async (page) => {
    await page.locator('.crop-dialog-handle.h-nw').focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowDown');
  },
  check: '.crop-dialog-handle.h-nw:focus-visible'
});
// Mid-drag: the bottom right corner held and pulled in.
await shot('dragging', {
  open: [wide(), {}],
  prepare: async (page) => {
    const h = await page.locator('.crop-dialog-handle.h-se').boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down();
    await page.mouse.move(h.x - 160, h.y - 90, { steps: 6 });
  }
});
// The picture still loading.
await shot('loading', { open: [wide(), {}], image: 'hold', check: '.crop-dialog-loading' });
// The original missing from the project folder, with Locate.
await bothThemes('missing', { open: [edited(), { locate: true }], image: 'fail', check: '.crop-dialog-off' });
// No site preview running yet.
await shot('no-preview', { open: [wide(), { devUrl: null }], check: '.crop-dialog-off' });
// Applying.
await shot('applying', { open: [edited(), { busy: true }], check: '.modal-foot .btn-primary:disabled' });
// A narrow window, a held shape showing its direction: the tools wrap.
await shot('narrow', { viewport: { width: 720, height: 820 }, open: [wide(), {}], prepare: pick('3:2') });

await browser.close();
const count = readdirSync(OUT).filter((f) => f.startsWith('crop-') && f.endsWith('.png')).length;
if (written.length !== 17 || count < written.length) throw new Error(`expected 17 captures, wrote ${written.length}, found ${count}`);
console.log(`crop and rotate capture: ${written.length} images in ${OUT}`);
