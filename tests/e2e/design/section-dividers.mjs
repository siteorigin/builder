// Design capture for the divider shapes in an exported site: Line, Line with icon, Wave and Angle inside sections of
// every tone, in cards, and restyled, on the light and the dark palette, at phone width, with Windows' forced colors,
// and printed. Opt-in only, never part of `npm run test:e2e`:
//
//   DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/section-dividers.mjs
//
// It needs no app build: section-dividers-site.ts generates the site from the catalogue as it stands, the site's own
// tools are installed once into a folder under the OS temp folder, and the site runs on its development server. The
// editor's canvas shows the same generated markup and styles, so these are also what an author sees while editing.
//
// Each capture is verified after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{palette or width}.png`. The printed state is the page
// printed to PDF the way a browser prints by default (no background graphics), shown as PNG (macOS `sips`).
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { chromium } from 'playwright';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('section dividers capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });

const ROOT = resolve(import.meta.dirname, '../../..');
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const SITE = join(realpathSync(tmpdir()), 'so-design-section-dividers-site');
const PORT = 5393;
const ORIGIN = `http://localhost:${PORT}`;

// The site's tools are kept between runs; everything else is generated afresh.
const tools = existsSync(join(SITE, 'node_modules', '@sveltejs', 'kit', 'package.json'));
if (existsSync(SITE))
  for (const name of readdirSync(SITE)) if (name !== 'node_modules') rmSync(join(SITE, name), { recursive: true, force: true });
mkdirSync(SITE, { recursive: true });
cpSync(join(ROOT, 'templates/sveltekit-brochure/files'), SITE, { recursive: true });
const gen = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.node.json', 'tests/e2e/design/section-dividers-site.ts', SITE], {
  cwd: ROOT,
  stdio: 'inherit'
});
if (gen.status !== 0) throw new Error('the site did not generate');
if (!tools) {
  const ci = spawnSync('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: SITE, stdio: 'inherit' });
  if (ci.status !== 0) throw new Error('the site tools did not install');
}

const server = spawn(join(SITE, 'node_modules/.bin/vite'), ['dev', '--port', String(PORT), '--strictPort'], {
  cwd: SITE,
  stdio: ['ignore', 'pipe', 'pipe']
});
let serverLog = '';
server.stdout.on('data', (d) => (serverLog += d));
server.stderr.on('data', (d) => (serverLog += d));
const stop = () => server.exitCode === null && server.kill();
process.on('exit', stop);
for (let i = 0; ; i++) {
  if (server.exitCode !== null) throw new Error(`the site's server stopped:\n${serverLog}`);
  if (
    await fetch(ORIGIN).then(
      (r) => r.ok,
      () => false
    )
  )
    break;
  if (i > 240) throw new Error(`the site's server never answered:\n${serverLog}`);
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch();
const written = [];
const errors = [];

/** The dividers page in a fresh tab: `scheme` picks the palette, `forced` emulates Windows' forced colors. */
async function open({ width = 1280, scheme = 'light', forced = false } = {}) {
  // Tall enough that each section fits whole, so a capture never scrolls under the sticky header.
  const context = await browser.newContext({
    viewport: { width, height: 1600 },
    deviceScaleFactor: 2,
    colorScheme: scheme,
    forcedColors: forced ? 'active' : 'none'
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${e}`));
  await page.goto(`${ORIGIN}/dividers/`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.documentElement.classList.contains('so-js'));
  await page.evaluate(() => document.fonts.ready);
  // The header stays where it is, so a section scrolled into view is never drawn under it.
  await page.addStyleTag({ content: '.so-header--sticky { position: static !important; }' });
  await page.waitForTimeout(300);
  await page.mouse.move(1, 1);
  return page;
}

/** The section that holds `text`. */
const sectionWith = (page, text) => page.locator('section.so-section').filter({ hasText: text }).first();

/**
 * How far the stroke of a Wave or Angle rule stands out from the ground behind it, as a contrast ratio: its painted
 * colour (as the browser computed it, forced colors included) laid over the nearest background, against that
 * background. A rule whose box is shown but whose ink has vanished scores about 1.
 */
function inkContrast(svg) {
  const parse = (c) => {
    const rgb = c.match(/^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/);
    if (rgb) return [+rgb[1], +rgb[2], +rgb[3], rgb[4] === undefined ? 1 : +rgb[4]];
    const srgb = c.match(/^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.]+))?\)$/);
    if (srgb) return [srgb[1] * 255, srgb[2] * 255, srgb[3] * 255, srgb[4] === undefined ? 1 : +srgb[4]];
    throw new Error(`unreadable colour ${c}`);
  };
  const path = svg.querySelector('path');
  const ink = parse(getComputedStyle(path).stroke);
  let el = svg.parentElement;
  let ground = [255, 255, 255, 1];
  for (; el; el = el.parentElement) {
    const bg = parse(getComputedStyle(el).backgroundColor);
    if (bg[3] > 0) {
      ground = bg;
      break;
    }
  }
  const shown = ink.slice(0, 3).map((v, i) => v * ink[3] + ground[i] * (1 - ink[3]));
  const lum = ([r, g, b]) =>
    [r, g, b]
      .map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
      .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [a, b] = [lum(shown), lum(ground)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

/** Every divider of these shapes inside `target` has a box and is shown, and every Wave and Angle has visible ink. */
async function check(name, target, shapes) {
  const selector = { line: 'hr.so-divider', icon: '.so-band-icon', wave: '.so-band--wave', angle: '.so-band--angle' };
  for (const shape of shapes) {
    const all = target.locator(selector[shape]);
    const count = await all.count();
    if (!count) throw new Error(`state "${name}" has no ${shape} divider; refusing to write`);
    for (let i = 0; i < count; i++) {
      const box = await all.nth(i).boundingBox();
      if (!box || box.width < 40 || !(await all.nth(i).isVisible()))
        throw new Error(`state "${name}": a ${shape} divider is not shown; refusing to write`);
      if (shape === 'wave' || shape === 'angle') {
        const contrast = await all.nth(i).evaluate(inkContrast);
        if (contrast < 1.5)
          throw new Error(`state "${name}": a ${shape} divider's line has vanished (contrast ${contrast.toFixed(2)}:1); refusing to write`);
      }
    }
  }
}

/** Capture one section once its dividers are verified. */
async function shot(name, target, shapes) {
  await target.scrollIntoViewIfNeeded();
  await target.page().waitForTimeout(200);
  await check(name, target, shapes);
  const path = join(OUT, `${name}.png`);
  await target.screenshot({ path, animations: 'disabled', caret: 'hide' });
  written.push(path);
  console.log('wrote', path);
}

const ALL = ['line', 'icon', 'wave', 'angle'];

// ---- Desktop, light and dark palettes ----
for (const scheme of ['light', 'dark']) {
  const page = await open({ scheme });
  await shot(`wave-in-section--${scheme}`, sectionWith(page, 'In section: wave'), ['wave']);
  await shot(`angle-in-section--${scheme}`, sectionWith(page, 'In section: angle'), ['angle']);
  for (const tone of scheme === 'light' ? ['default', 'muted', 'inverse', 'brand'] : ['default', 'inverse'])
    await shot(`family-${tone}--${scheme}`, sectionWith(page, `Shapes on ${tone}`), ALL);
  await shot(`cards--${scheme}`, sectionWith(page, 'Dividers in cards'), ['wave', 'angle', 'line']);
  if (scheme === 'light') await shot('restyled--light', sectionWith(page, 'Restyled dividers'), ['wave', 'angle']);
  await page.context().close();
}

// ---- Phone ----
{
  const page = await open({ width: 390 });
  await shot('wave-in-section--phone', sectionWith(page, 'In section: wave'), ['wave']);
  await shot('family-default--phone', sectionWith(page, 'Shapes on default'), ALL);
  await shot('cards--phone', sectionWith(page, 'Dividers in cards'), ['wave', 'angle', 'line']);
  await page.context().close();
}

// ---- Windows' forced colors ----
{
  const page = await open({ forced: true });
  await shot('family-default--forced', sectionWith(page, 'Shapes on default'), ALL);
  await shot('family-inverse--forced', sectionWith(page, 'Shapes on inverse'), ALL);
  await page.context().close();
}

// ---- Printed, as a browser prints by default: no background graphics ----
{
  const page = await open();
  const target = sectionWith(page, 'Shapes on default');
  await check('family-default--print', target, ALL);
  // Only that section, so it fills the first sheet.
  await target.evaluate((el) => {
    for (const s of document.querySelectorAll('header, footer, section.so-section')) if (s !== el) s.style.display = 'none';
  });
  const pdf = join(OUT, 'family-default--print.pdf');
  await page.pdf({
    path: pdf,
    printBackground: false,
    width: '800px',
    height: '1100px',
    margin: { top: '24px', bottom: '24px', left: '24px', right: '24px' }
  });
  const png = join(OUT, 'family-default--print.png');
  const sips = spawnSync('sips', ['-s', 'format', 'png', '-s', 'dpiWidth', '144', '-s', 'dpiHeight', '144', pdf, '--out', png], {
    encoding: 'utf8'
  });
  rmSync(pdf, { force: true });
  if (sips.status !== 0 || !existsSync(png)) throw new Error(`the printed page did not convert to PNG:\n${sips.stderr}`);
  written.push(png);
  console.log('wrote', png);
  await page.context().close();
}

await browser.close();
stop();
if (errors.length) throw new Error(`page errors:\n${errors.join('\n')}`);
const onDisk = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`section dividers capture: ${written.length} images written, ${onDisk} PNGs in ${OUT}`);
if (onDisk < written.length) throw new Error('fewer images on disk than were written');
