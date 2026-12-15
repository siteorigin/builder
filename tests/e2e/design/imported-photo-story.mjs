// Design capture for how imported WordPress pages compose a photograph with the story around it (#6291): pages that
// tell a short story around one picture, a page whose picture comes before an article list, a picture with a two-line
// caption, a lead picture and a genuine gallery, imported into the Business design as an author's first import makes
// them, each captured whole at desktop, tablet and phone width. Opt-in only, never part of `npm run test:e2e`:
//
//   DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out [DESIGN_SITE_DIR=/abs/site] node tests/e2e/design/imported-photo-story.mjs
//
// It needs no app build: imported-photo-story-site.ts imports the pages with the posts import as it stands and
// generates the site from the catalogue, the site's own tools are installed once into the site folder (under the OS
// temp folder unless DESIGN_SITE_DIR names one), and the site runs on its development server. The editor's canvas
// shows the same generated markup and styles, so these are also what an author sees after the import.
//
// Each capture is verified after it settles: the page's title is shown, and every picture the page holds has loaded;
// a state that did not render throws instead of writing a plausible-looking wrong image. Files are named
// `{page}--{width}.png`, with the sections each page was given printed beside them in `sections.txt`.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { chromium } from 'playwright';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('imported photo story capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });

const ROOT = resolve(import.meta.dirname, '../../..');
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const SITE = process.env.DESIGN_SITE_DIR ?? join(realpathSync(tmpdir()), 'so-design-imported-photo-story-site');
const PORT = 5394;
const ORIGIN = `http://localhost:${PORT}`;

// The site's tools are kept between runs; everything else is generated afresh.
const tools = existsSync(join(SITE, 'node_modules', '@sveltejs', 'kit', 'package.json'));
if (existsSync(SITE))
  for (const name of readdirSync(SITE)) if (name !== 'node_modules') rmSync(join(SITE, name), { recursive: true, force: true });
mkdirSync(SITE, { recursive: true });
cpSync(join(ROOT, 'templates/sveltekit-brochure/files'), SITE, { recursive: true });
const gen = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.node.json', 'tests/e2e/design/imported-photo-story-site.ts', SITE], {
  cwd: ROOT,
  encoding: 'utf8'
});
process.stdout.write(gen.stdout);
process.stderr.write(gen.stderr);
if (gen.status !== 0) throw new Error('the site did not generate');
const sections = gen.stdout.split('\n').filter((l) => l.startsWith('SECTIONS '));
writeFileSync(join(OUT, 'sections.txt'), `${sections.join('\n')}\n`);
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
  if (i > 480) throw new Error(`the site's server never answered:\n${serverLog}`);
  await new Promise((r) => setTimeout(r, 250));
}

const browser = await chromium.launch();
const written = [];
const errors = [];

// Each page with its title, as the import names it.
const PAGES = [
  ['residencies', 'Artist residencies'],
  ['classes', 'Pottery workshops'],
  ['dispatch', 'Port Meridian Dispatch'],
  ['kiln', 'The wood kiln'],
  ['gallery', 'Studio gallery']
];
const WIDTHS = [
  [1280, 'desktop', 1],
  [852, 'tablet', 1],
  [390, 'phone', 2]
];

// Each page visited once first: the development server optimizes the dependencies a page needs on its first visit and
// restarts for them, which would otherwise land in the middle of a capture.
{
  const warm = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await warm.newPage();
  for (const [slug] of PAGES) await page.goto(`${ORIGIN}/${slug}/`, { waitUntil: 'networkidle', timeout: 180_000 }).catch(() => undefined);
  await page.waitForTimeout(3_000);
  for (const [slug] of PAGES) await page.goto(`${ORIGIN}/${slug}/`, { waitUntil: 'networkidle', timeout: 180_000 });
  await warm.close();
}

for (const [width, label, scale] of WIDTHS) {
  // Reduced motion: the site arms no entrances then, so every section is drawn as it ends up however busy the machine.
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    deviceScaleFactor: scale,
    colorScheme: 'light',
    reducedMotion: 'reduce'
  });
  for (const [slug, title] of PAGES) {
    // The development server reloads a page when it first optimizes a dependency, which undoes the capture's own styles
    // and replays the entrances: a capture that saw a reload is taken again, never written as it was.
    for (let attempt = 1; ; attempt++) {
      const reloaded = await capture(context, slug, title, label);
      if (!reloaded) break;
      if (attempt === 3) throw new Error(`page "${slug}" (${label}) kept reloading while it was captured; refusing to write`);
      console.log(`retrying ${slug} (${label}): it reloaded while it was captured`);
    }
  }
  await context.close();
}

/** Captures one page at one width; true when the page reloaded while it was being captured (nothing kept then). */
async function capture(context, slug, title, label) {
  const page = await context.newPage();
  let navigations = 0;
  try {
    page.on('pageerror', (e) => errors.push(`${slug} ${label}: ${e}`));
    // A first visit compiles the page on the development server, which can take a while on a busy machine.
    await page.goto(`${ORIGIN}/${slug}/`, { waitUntil: 'networkidle', timeout: 180_000 });
    await page.waitForFunction(() => document.documentElement.classList.contains('so-js'), undefined, { timeout: 60_000 });
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigations++;
    });
    await page.evaluate(() => document.fonts.ready);
    // The header stays where it is, so a long page is never drawn with it over its middle.
    await page.addStyleTag({ content: '.so-header--sticky { position: static !important; }' });
    // Every picture is loaded before it is shown: lazy ones are asked for now.
    await page.evaluate(() => document.querySelectorAll('img').forEach((img) => img.setAttribute('loading', 'eager')));
    await page.waitForFunction(
      () => [...document.querySelectorAll('main img')].every((img) => img.complete && img.naturalWidth > 0),
      undefined,
      {
        timeout: 60_000
      }
    );
    // Scrolled through once, so every section's entrance has played and none is captured before it shows.
    await page.evaluate(async () => {
      for (let y = 0; y < document.documentElement.scrollHeight; y += Math.round(innerHeight / 2)) {
        scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 120));
      }
      scrollTo(0, 0);
    });
    await page.mouse.move(1, 1);
    const shown = await page
      .waitForFunction(
        () => [...document.querySelectorAll('main .so-section')].every((el) => Number(getComputedStyle(el).opacity) >= 0.99),
        undefined,
        { timeout: 15_000 }
      )
      .then(
        () => true,
        () => false
      );
    if (!shown) throw new Error(`page "${slug}" (${label}) has a section still hidden by an entrance; refusing to write`);
    await page.waitForTimeout(300);
    const titled = await page
      .waitForFunction(
        (want) => {
          const h = document.querySelector('h1');
          return !!h && h.getBoundingClientRect().height > 0 && h.textContent.replace(/\s+/g, ' ').trim() === want;
        },
        title,
        { timeout: 15_000 }
      )
      .then(
        () => true,
        () => false
      );
    if (!titled) throw new Error(`page "${slug}" (${label}) did not render its title "${title}"; refusing to write`);
    const pictures = await page.locator('main img').count();
    if (!pictures) throw new Error(`page "${slug}" (${label}) shows no picture; refusing to write`);
    const main = page.locator('main').first();
    const path = join(OUT, `${slug}--${label}.png`);
    const shot = await main.screenshot({ animations: 'disabled', caret: 'hide' });
    if (navigations) return true;
    writeFileSync(path, shot);
    written.push(path);
    console.log('wrote', path);
    return false;
  } catch (e) {
    if (navigations) return true;
    throw e;
  } finally {
    await page.close();
  }
}

await browser.close();
stop();
if (errors.length) throw new Error(`page errors:\n${errors.join('\n')}`);
const expected = PAGES.length * WIDTHS.length;
const pngs = readdirSync(OUT).filter((f) => f.endsWith('.png') && written.includes(join(OUT, f)));
if (pngs.length !== expected) throw new Error(`wrote ${pngs.length} captures, expected ${expected}`);
console.log(`imported photo story capture: ${pngs.length} images in ${OUT}`);
