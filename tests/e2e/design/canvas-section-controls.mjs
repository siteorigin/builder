// Design capture for the controls a selected section carries on the canvas, seen together: the vertical padding
// handles on its top and bottom bands, the Add (+) buttons on its top and bottom edges, and the grips beside the page
// that resize the preview. A specimen, not the running editor: the editor's own stylesheets (tokens, primitives,
// Canvas.css) over the overlay's real markup, placed where overlayControls.ts, add-place.ts and spacing-drag.ts put it, on
// stand-in sections (a testimonials section, a dark one, one in the selection's own blue, a photo). It needs no
// preview server, so it renders in seconds and on any machine. Hover, focus and press are real input. Opt-in only,
// never part of `npm run test:e2e`:
//
//   DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/canvas-section-controls.mjs
//
// Each capture is verified on screen before it is written; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('canvas section controls capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'canvas-section-controls');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-controls-')));
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const css = (p) => pathToFileURL(join(ROOT, 'src/renderer/src', p)).href;

// The page width the frame shows, and the room round it the canvas keeps (its 28px padding plus the grips' gutter).
const PAGE = 1040;
const W = PAGE + 2 * 140;
const PLUS =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>';

const quote = (q, name, role) => `<div class="card"><div class="mark">❞</div><p>${q}</p><b>${name}</b><span>${role}</span></div>`;
/** Stand-in sections, each `pad` px of padding above and below its content. */
const SECTIONS = {
  quotes: {
    pad: 96,
    bg: '#f0eee9',
    ink: '#1c1b19',
    html: `<div class="eyebrow">Kind words</div><h2>What our clients say</h2><div class="cards">${quote('They listened properly, explained every option and delivered exactly what was promised.', 'Amelia Hart', 'Homeowner, Ashford')}${quote('Calm, organised and genuinely good company. We would not hesitate to work with the team again.', 'Daniel Okafor', 'Owner, Copperline Café')}${quote('The attention to detail is remarkable. Every visitor asks who designed our new studio.', 'Priya Raman', 'Founder, Fernhill Yoga')}</div>`
  },
  dark: {
    pad: 80,
    bg: '#14213d',
    ink: '#ffffff',
    html: '<h2>Commissions open for spring</h2><p class="lead">Tell us about the room and we will come back within a week.</p>'
  },
  blue: {
    pad: 72,
    bg: '#1766c0',
    ink: '#ffffff',
    html: '<h2>Book a free consultation</h2><p class="lead">Thirty minutes, at the studio or on a call.</p>'
  },
  photo: {
    pad: 120,
    bg: 'linear-gradient(135deg, #6b7a5e 0%, #c9b79c 38%, #f4efe6 52%, #8a6f55 70%, #2f3a2c 100%)',
    ink: '#ffffff',
    html: '<h2 style="text-shadow:0 1px 8px rgb(0 0 0 / .4)">Rooms that hold the light</h2>'
  }
};

function page(theme) {
  return `<!doctype html><html data-appearance="${theme}"><head><meta charset="utf-8">
<style>@layer tokens, reset, base, primitives, layout, components;</style>
<link rel="stylesheet" href="${css('styles/tokens.css')}"><link rel="stylesheet" href="${css('styles/reset.css')}">
<link rel="stylesheet" href="${css('styles/primitives.css')}"><link rel="stylesheet" href="${css('panels/Canvas.css')}">
<style>
  html, body { margin: 0; background: var(--canvas); font-family: var(--font); }
  .scene { position: relative; width: ${W}px; padding: 40px 0; background-color: var(--canvas); background-image: radial-gradient(var(--canvas-dots) 1px, transparent 1px); background-size: 16px 16px; }
  .scene .frame-wrap { margin: 0 auto; width: ${PAGE}px; }
  .scene .frame-box { position: relative; transform: none; }
  .scene.narrow .frame-wrap { width: 640px; }
  .site { font-family: Inter, -apple-system, system-ui, sans-serif; }
  .site section { box-sizing: border-box; padding-inline: 56px; }
  .site .strip { height: 64px; background: #faf9f6; }
  .site .eyebrow { font-size: 12px; letter-spacing: .12em; text-transform: uppercase; color: #2f5d4a; font-weight: 600; }
  .site h2 { margin: 10px 0 0; font: 600 40px/1.1 Georgia, 'Times New Roman', serif; letter-spacing: -.01em; }
  .site .lead { margin: 14px 0 0; font-size: 17px; opacity: .85; }
  .site .cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; margin-top: 40px; }
  .scene.narrow .site .cards { grid-template-columns: 1fr; }
  .site .card { background: #fff; border-radius: 18px; padding: 24px; display: flex; flex-direction: column; gap: 6px; color: #1c1b19; }
  .site .card .mark { color: #c98b4e; font-size: 34px; line-height: 1; }
  .site .card p { margin: 4px 0 14px; font-size: 15px; line-height: 1.6; }
  .site .card b { font-size: 14px; } .site .card span { font-size: 13px; color: #5d5a55; }
</style></head><body></body></html>`;
}

/** One scene: a strip of the section above, the selected section, a strip below; and the controls on it. */
function scene({ id, kind = 'quotes', narrow = false, extra = '' }) {
  const s = SECTIONS[kind];
  const width = narrow ? 640 : PAGE;
  return { id, kind, narrow, width, s, extra };
}

const app = await electron.launch({ args: [writeMain()], env: { ...process.env, SITEORIGIN_HEADLESS: '1' } });
function writeMain() {
  const main = join(WORK, 'main.cjs');
  writeFileSync(
    main,
    `const { app, BrowserWindow } = require('electron');
app.whenReady().then(() => {
  const w = new BrowserWindow({ show: false, width: ${W}, height: 900, webPreferences: { backgroundThrottling: false } });
  w.loadURL('about:blank');
});`
  );
  return main;
}
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: 900, deviceScaleFactor: 2, mobile: false });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

/** Draw a scene into the page, in a theme, and return the geometry of its selected section. */
async function draw(theme, sc) {
  const htmlPath = join(WORK, `specimen-${theme}.html`);
  writeFileSync(htmlPath, page(theme));
  await win.goto(pathToFileURL(htmlPath).href);
  await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  return win.evaluate(
    ({ sc, PLUS }) => {
      const { s, width } = sc;
      const body = document.body;
      body.innerHTML = `<div class="scene${sc.narrow ? ' narrow' : ''}"><div class="frame-wrap"><div class="frame-box site">
        <section class="strip"></section>
        <section class="sel" style="padding-block:${s.pad}px;background:${s.bg};color:${s.ink}">${s.html}</section>
        <section class="strip"></section></div><div class="overlay-layer"><div class="overlay-clip"></div></div></div></div>`;
      const wrap = body.querySelector('.frame-wrap');
      const box = body.querySelector('.frame-box');
      wrap.style.height = `${box.offsetHeight}px`;
      const sel = body.querySelector('section.sel');
      const b = { left: 0, top: sel.offsetTop, width, height: sel.offsetHeight };
      const layer = body.querySelector('.overlay-layer');
      const clip = body.querySelector('.overlay-clip');
      clip.insertAdjacentHTML(
        'beforeend',
        `<div class="ov-box ov-selected" style="left:${b.left}px;top:${b.top}px;width:${b.width}px;height:${b.height}px"></div>`
      );
      // add-place.ts: on the edge, three quarters across.
      const x = b.left + Math.max(b.width * 0.75, b.width / 2 + Math.min(28, b.width / 4) + 30);
      for (const [side, y] of [
        ['before', b.top],
        ['after', b.top + b.height]
      ])
        layer.insertAdjacentHTML(
          'beforeend',
          `<span class="ov-add-at"><button type="button" class="ov-add ${side}" data-side="${side}" aria-label="Add a section ${side === 'before' ? 'above' : 'below'}" aria-haspopup="dialog" aria-expanded="false" style="left:${x}px;top:${y}px">${PLUS}</button><span class="ov-add-mark line" style="left:${b.left}px;top:${y}px;width:${b.width}px"></span></span>`
        );
      // spacing-drag.ts paddingGripAt: the middle of the band, at the box's middle.
      const depth = Math.min(s.pad / 2, s.pad - 12);
      layer.insertAdjacentHTML(
        'beforeend',
        `<div class="ov-space-group" role="group" aria-label="Spacing handles">
          <div class="ov-space-handle padding y" data-side="top" tabindex="0" role="slider" aria-label="Padding, top" style="left:${b.left + b.width / 2}px;top:${b.top + depth}px"></div>
          <div class="ov-space-handle padding y" data-side="bottom" tabindex="0" role="slider" aria-label="Padding, bottom" style="left:${b.left + b.width / 2}px;top:${b.top + b.height - depth}px"></div>
        </div>`
      );
      // useFrameResize's frameHandle: one in each gutter.
      for (const side of ['left', 'right'])
        wrap.insertAdjacentHTML(
          'beforeend',
          `<div class="frame-handle ${side}" data-side="${side}" tabindex="0" role="separator" aria-orientation="vertical" aria-label="Preview width, ${side} edge"></div>`
        );
      return { ...b, pad: s.pad, depth, addX: x };
    },
    { sc, PLUS }
  );
}

/** The bands and readout SpacingHandles draws for the top handle, pointed at (`hover`) or dragged by `dy`. */
async function spacingPeek(geo, how, dy = 0) {
  await win.evaluate(
    ({ geo, how, dy }) => {
      const layer = document.querySelector('.overlay-layer');
      const h = document.querySelector('.ov-space-handle[data-side="top"]');
      const pad = geo.pad + dy;
      if (how === 'drag') {
        h.classList.add('active');
        h.style.top = `${geo.top + geo.depth + dy}px`;
      }
      layer.insertAdjacentHTML(
        'afterbegin',
        `<div class="ov-space-band padding" style="left:${geo.left}px;top:${geo.top}px;width:${geo.width}px;height:${pad}px"></div>`
      );
      const hud =
        how === 'focus'
          ? `<span class="main"><span class="what">Padding top</span><span class="val">Large (${geo.pad}px)</span></span><span class="hint">Arrow keys, <kbd>Option</kbd>+arrow for 1px</span>`
          : how === 'drag'
            ? `<span class="main"><span class="what">Padding top</span><span class="val">Extra large (${pad}px)</span><span class="was">was Large (${geo.pad}px)</span></span><span class="hint"><kbd>Option</kbd> for exact pixels</span>`
            : `<span class="main"><span class="what">Padding top</span><span class="val">Large (${geo.pad}px)</span></span><span class="hint">Drag to change</span>`;
      layer.insertAdjacentHTML(
        'beforeend',
        `<div class="ov-space-hud${how === 'drag' ? '' : ` peek ${how}`}" data-testid="spacing-hud" style="left:${geo.left + geo.width / 2 + 26}px;top:${geo.top + geo.depth + dy - 12}px">${hud}</div>`
      );
    },
    { geo, how, dy }
  );
}

/** The app tooltip, as Radix draws it, above a control. */
async function tip(sel, name, state, side = 'top') {
  await win.evaluate(
    ({ sel, name, state, side }) => {
      const el = document.querySelector(sel);
      const r = el.getBoundingClientRect();
      const t = document.createElement('div');
      t.className = 'tip';
      t.dataset.side = side;
      const y = side === 'bottom' ? r.bottom + scrollY + 8 : r.top + scrollY - 8;
      t.style.cssText = `position:absolute;left:${r.left + r.width / 2 + scrollX}px;top:${y}px;transform:translate(-50%,${side === 'bottom' ? '0' : '-100%'});z-index:10`;
      t.innerHTML = `<span class="tip-main"><span class="tip-name">${name}</span></span>${state ? `<span class="tip-state">${state}</span>` : ''}`;
      document.body.append(t);
    },
    { sel, name, state, side }
  );
}

/** Write the scene's region round `around` (selectors), `pad` past it, once `check` shows. */
async function shot(state, theme, check, around, pad) {
  await pause(120);
  if (
    !(await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false))
  )
    throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
  const boxes = [];
  for (const sel of around)
    for (const b of await win.locator(sel).evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height };
      })
    ))
      if (b.width || b.height) boxes.push(b);
  const scene = await win.locator('.scene').boundingBox();
  const x0 = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad);
  const y0 = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const x1 = Math.min(W, Math.max(...boxes.map((b) => b.x + b.width)) + pad);
  const y1 = Math.min(scene.y + scene.height, Math.max(...boxes.map((b) => b.y + b.height)) + pad);
  const png = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0, scale: 1 }
  });
  const path = join(OUT, `${state}--${theme}.png`);
  writeFileSync(path, Buffer.from(png.data, 'base64'));
  written.push(path);
  console.log('wrote', path);
}

const hover = async (sel) => {
  const b = await win.locator(sel).first().boundingBox();
  await win.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 2 });
};
const keyFocus = async (sel) => {
  await win.locator(sel).first().focus();
  await win.keyboard.press('Tab');
  await win.keyboard.press('Shift+Tab');
  if (
    !(await win
      .locator(sel)
      .first()
      .evaluate((el) => el.matches(':focus-visible')))
  )
    throw new Error(`${sel} did not take keyboard focus`);
};
const WHOLE = ['.ov-selected', '.frame-handle'];
const TOP = ['.ov-space-handle[data-side="top"]', '.ov-add.before'];

for (const theme of ['light', 'dark']) {
  const quotes = scene({ id: 'quotes' });
  await draw(theme, quotes);
  await shot('quotes-rest', theme, '.ov-add', WHOLE, 24);
  if (theme === 'dark') continue;
  await shot('quotes-top-zoom', theme, '.ov-space-handle', TOP, 60);
  await shot('quotes-grip-zoom', theme, '.frame-handle.left', ['.frame-handle.left'], 60);

  // Vertical padding: pointed at, dragged, focused.
  let geo = await draw(theme, quotes);
  await hover('.ov-space-handle[data-side="top"]');
  await spacingPeek(geo, 'hover');
  await shot('padding-hover', theme, '.ov-space-hud', [...TOP, '.ov-space-hud'], 50);
  geo = await draw(theme, quotes);
  await win.mouse.move(2, 2);
  await spacingPeek(geo, 'drag', 32);
  await shot('padding-drag', theme, '.ov-space-handle.active', [...TOP, '.ov-space-hud', '.ov-space-band'], 40);
  geo = await draw(theme, quotes);
  await keyFocus('.ov-space-handle[data-side="top"]');
  await spacingPeek(geo, 'focus');
  await shot('padding-focus', theme, '.ov-space-handle:focus-visible', [...TOP, '.ov-space-hud'], 50);

  // Add above and below: pointed at (its landing line and tooltip), focused, open.
  await draw(theme, quotes);
  await hover('.ov-add.before');
  await tip('.ov-add.before', 'Add a section above Testimonials');
  await shot('add-before-hover', theme, '.ov-add.before:hover', [...TOP, '.tip'], 50);
  await draw(theme, quotes);
  await hover('.ov-add.after');
  await tip('.ov-add.after', 'Add a section below Testimonials', undefined, 'bottom');
  await shot('add-after-hover', theme, '.ov-add.after:hover', ['.ov-add.after', '.ov-space-handle[data-side="bottom"]', '.tip'], 50);
  await draw(theme, quotes);
  await keyFocus('.ov-add.before');
  await shot('add-before-focus', theme, '.ov-add.before:focus-visible', TOP, 60);
  await draw(theme, quotes);
  await win.mouse.move(2, 2);
  await win.locator('.ov-add.after').evaluate((el) => el.setAttribute('aria-expanded', 'true'));
  await shot('add-after-open', theme, '.ov-add[aria-expanded="true"]', ['.ov-add.after', '.ov-space-handle[data-side="bottom"]'], 60);

  // Resize the preview: pointed at (with its tooltip), dragged, focused.
  await draw(theme, quotes);
  await hover('.frame-handle.right');
  await tip('.frame-handle.right', 'Resize the preview', 'Drag, or use the arrow keys');
  await shot('grip-hover', theme, '.frame-handle.right:hover', ['.frame-handle.right', '.tip'], 60);
  await draw(theme, quotes);
  await win.locator('.frame-handle.right').evaluate((el) => el.classList.add('dragging'));
  await win.mouse.move(2, 2);
  await shot('grip-drag', theme, '.frame-handle.dragging', ['.frame-handle.right'], 60);
  await draw(theme, quotes);
  await keyFocus('.frame-handle.left');
  await shot('grip-focus', theme, '.frame-handle.left:focus-visible', ['.frame-handle.left'], 60);
}

// The controls on pages that test them: dark, the selection's own blue, a photo; and a narrow page.
for (const kind of ['dark', 'blue', 'photo']) {
  await draw('light', scene({ id: kind, kind }));
  await win.mouse.move(2, 2);
  await shot(`${kind}-rest`, 'light', '.ov-add', WHOLE, 24);
}
{
  const geo = await draw('light', scene({ id: 'dark', kind: 'dark' }));
  await hover('.ov-space-handle[data-side="top"]');
  await spacingPeek(geo, 'hover');
  await shot('dark-padding-hover', 'light', '.ov-space-hud', [...TOP, '.ov-space-hud'], 50);
}
await draw('light', scene({ id: 'narrow', narrow: true }));
await win.mouse.move(2, 2);
await shot('narrow-rest', 'light', '.ov-add', WHOLE, 24);

await app.close();
rmSync(WORK, { recursive: true, force: true });
const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`canvas section controls capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) throw new Error('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
