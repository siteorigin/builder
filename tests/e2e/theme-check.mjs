// Theme check (#3781): a theme an author is making, loaded from its build folder as a development theme, made into
// real projects by the built app, exported as websites and looked at page by page, so an author (or an agent working
// for one) learns whether everything works before the theme is released. Nothing is installed, signed or published:
// the folders are read for this run only, in a profile of its own.
//
//   node tests/e2e/theme-check.mjs --dev-packs <folder>[:<folder>…] --theme <id> [options]
//
//   --dev-packs <folders>  folders holding release folders, as SITEORIGIN_DEV_PACKS takes them (builder-themes'
//                          `npm run builder:check` names its build); `;` separates them on Windows
//   --theme <id>           the theme to check
//   --starters <ids|all>   its site kits to make, comma-separated, `blank` and `showcase` among them if wanted
//                          (default: every site kit, then `showcase`, which places every component once)
//   --variations <mode>    `default` (each starter in its own style, and the theme's default kit in every style
//                          variation), `all` (every kit in every variation), `none`, or variation IDs; the showcase
//                          is always drawn in the theme's own style
//   --sample-images        fill the kits with their sample pictures
//   --out <folder>         where report.json and the screenshots go (default: $SHOTS/theme-check-<theme>)
//   --max-pages <n>        the most pages of one website to open (default 40; 404.html is never one)
//
// Each case: the project is made through the New project call, its editor screenshotted with the preview ready, its
// website exported (the export builds it with SvelteKit), and every page of the export served and opened at 1280 and
// 390 pixels wide, each screenshotted whole, with its console errors, page errors, failed requests and sideways
// overflow recorded. report.json lists every case's errors (which fail the run) and warnings, and the themes the app
// loaded and refused. Needs `npm run build` first.
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, extname, join, relative, resolve, sep } from 'node:path';
import { chromium } from 'playwright';
import { launch, scratch, step, withTimeout } from './harness.mjs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  if (!v || v.startsWith('--')) throw new Error(`${name} needs a value.`);
  return v;
};
const devPacks = opt('--dev-packs');
const themeId = opt('--theme');
if (!devPacks || !themeId) {
  console.error(
    'Usage: node tests/e2e/theme-check.mjs --dev-packs <folders> --theme <id> [--starters <ids|all>] [--variations default|all|none|<ids>] [--sample-images] [--out <folder>]'
  );
  process.exit(2);
}
const folders = devPacks
  .split(delimiter)
  .map((d) => d.trim())
  .filter(Boolean)
  .map((d) => resolve(d));
for (const f of folders) if (!existsSync(f)) throw new Error(`The development theme folder ${f} does not exist: build the theme first.`);
const sampleImages = args.includes('--sample-images');
const maxPages = Number(opt('--max-pages') ?? 40);
if (!Number.isInteger(maxPages) || maxPages < 1) throw new Error('--max-pages is a whole number of pages, 1 or more.');

const { WORK, SHOTS, cleanup } = scratch(`theme-check-${themeId}`);
const OUT = resolve(opt('--out') ?? join(SHOTS, `theme-check-${themeId}`));
mkdirSync(OUT, { recursive: true });

const report = {
  theme: themeId,
  devPacks: folders,
  startedAt: new Date().toISOString(),
  loaded: [],
  refused: [],
  cases: [],
  ok: false
};
const write = () => writeFileSync(join(OUT, 'report.json'), JSON.stringify(report, null, 2));

let app, win, editorErrors, browser;
let failed = false;
try {
  step('the app, with the development folders');
  for (const f of folders) if (!existsSync(f)) throw new Error(`No development theme folder ${f}.`);
  ({
    app,
    win,
    errors: editorErrors
  } = await launch(WORK, { SITEORIGIN_DEV_PACKS: folders.join(delimiter), SITEORIGIN_ALLOW_DEV_PACKS: '1' }));
  browser = await chromium.launch();

  step('the themes the app loaded from the development folders');
  const catalogue = await win.evaluate(() => window.builder.app.catalogue());
  report.loaded = catalogue.packs.map((p) => ({ id: p.id, version: p.version, source: p.source ?? null }));
  report.refused = catalogue.refused.map((r) => ({ dir: r.dir, packId: r.packId ?? null, reason: r.reason, dev: !!r.dev }));
  for (const r of report.refused) console.log(`  refused ${r.packId ?? r.dir}: ${r.reason}`);
  const theme = catalogue.packs.find((p) => p.id === themeId);
  if (!theme) {
    const refused = report.refused.find((r) => r.packId === themeId);
    throw new Error(
      refused
        ? `The app refused ${themeId}: ${refused.reason}`
        : `No theme ${themeId} loaded (loaded: ${report.loaded.map((p) => p.id).join(', ') || 'none'}).`
    );
  }
  // A development build the app refused can leave another release with its ID loaded: checking that would prove nothing.
  if (theme.source !== 'dev') {
    const refused = report.refused.find((r) => r.packId === themeId && r.dev);
    throw new Error(
      `${themeId} loaded from ${theme.source ?? 'the app'}, not from the development folders${refused ? `, which the app refused: ${refused.reason}` : ''}.`
    );
  }
  console.log(
    `  ${theme.name} ${theme.version} (${theme.source}) with ${theme.siteKits?.length ?? 0} site kits and ${theme.styleVariations?.length ?? 0} style variations`
  );

  const kits = (theme.siteKits ?? []).map((k) => k.id);
  const defaultKit = theme.defaults?.siteKit && kits.includes(theme.defaults.siteKit) ? theme.defaults.siteKit : kits[0];
  const variations = (theme.styleVariations ?? []).map((v) => v.id);
  const startersArg = opt('--starters') ?? 'all';
  const starters =
    startersArg === 'all'
      ? [...kits, 'showcase']
      : startersArg
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
  if (!starters.length) throw new Error('--starters names no starter.');
  for (const s of starters)
    if (![...kits, 'blank', 'showcase'].includes(s))
      throw new Error(`${theme.name} has no starter ${s}: its kits are ${kits.join(', ') || 'none'}.`);
  const mode = opt('--variations') ?? 'default';
  /** @type {{ starter: string, variation: string | null }[]} */
  const cases = [];
  const add = (starter, variation) => {
    if (!cases.some((c) => c.starter === starter && c.variation === variation)) cases.push({ starter, variation });
  };
  // Each starter in its own style (a kit's, when it names one), then in style variations. The showcase takes none: it
  // is drawn in the theme's own style whatever is asked.
  const styled = starters.filter((s) => s !== 'showcase');
  for (const s of starters) add(s, null);
  if (mode === 'all') for (const s of styled) for (const v of variations) add(s, v);
  else if (mode === 'default') {
    const first = styled.includes(defaultKit) ? defaultKit : styled[0];
    if (first) for (const v of variations) add(first, v);
  } else if (mode !== 'none') {
    const named = mode
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    for (const v of named)
      if (!variations.includes(v)) throw new Error(`${theme.name} has no style variation ${v}: ${variations.join(', ') || 'none'}.`);
    for (const s of styled) for (const v of named) add(s, v);
  }
  if (!cases.length) throw new Error('No case to check.');

  for (const c of cases) {
    const name = `${c.starter}${c.variation ? ` in ${c.variation}` : ''}`;
    // Numbered, so a kit called studio-dark and studio in dark never share a folder.
    const slug = `${String(cases.indexOf(c) + 1).padStart(2, '0')}-${c.starter}${c.variation ? `--${c.variation}` : ''}`;
    const dir = join(OUT, slug);
    mkdirSync(dir, { recursive: true });
    const result = { name, folder: slug, starter: c.starter, variation: c.variation, errors: [], warnings: [], pages: [], editor: null };
    report.cases.push(result);
    const errorsBefore = editorErrors.length;
    step(`${theme.name}: ${c.starter}${c.variation ? ` in ${c.variation}` : ''}`);
    try {
      await withTimeout(
        makeProject({
          name: `Check ${slug}`,
          parentDir: join(WORK, 'projects'),
          starter: c.starter,
          themeId,
          // Left out for the kit's own style: null would ask for none, over the style the kit names.
          ...(c.variation ? { variation: c.variation } : {}),
          sampleImages
        }),
        180000,
        'Making the project'
      );
      await win.waitForTimeout(500);
      result.editor = relative(OUT, join(dir, 'editor.png'));
      await win.screenshot({ path: join(dir, 'editor.png') });
    } catch (e) {
      result.errors.push(`The project could not be made: ${e.message}`);
      await win.screenshot({ path: join(dir, 'editor-failed.png') }).catch(() => undefined);
      write();
      continue;
    }

    const exportDir = join(WORK, 'exports', slug);
    mkdirSync(join(WORK, 'exports'), { recursive: true });
    const exported = await withTimeout(
      win.evaluate((dest) => window.builderTest.exportStatic(dest), exportDir),
      600000,
      'Exporting the website'
    ).catch((e) => ({ ok: false, message: e.message, warnings: [] }));
    for (const w of exported.warnings ?? []) result.warnings.push(`Export: ${w}`);
    if (!exported.ok) {
      result.errors.push(`The website did not export: ${exported.message}${exported.details ? `\n${exported.details}` : ''}`);
      write();
      continue;
    }
    const site = siteRoot(exported.path ?? exportDir);
    if (!site) {
      result.errors.push(`The export at ${exported.path ?? exportDir} holds no index.html.`);
      write();
      continue;
    }
    const routes = htmlRoutes(site).slice(0, maxPages);
    console.log(`  exported ${routes.length} pages`);
    const server = await serve(site);
    try {
      for (const route of routes) {
        const page = { route, shots: {}, consoleErrors: [], pageErrors: [], failedRequests: [], otherHosts: [], overflow: [] };
        result.pages.push(page);
        for (const [label, viewport] of [
          ['desktop', { width: 1280, height: 800 }],
          ['mobile', { width: 390, height: 844 }]
        ]) {
          // Reduced motion, as a capture should be: sections that reveal as they scroll in are shown at rest.
          const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce' });
          const tab = await context.newPage();
          tab.on('console', (m) => m.type() === 'error' && page.consoleErrors.push(`${label}: ${m.text()}`));
          tab.on('pageerror', (e) => page.pageErrors.push(`${label}: ${e.message}`));
          // The export's own files failing is the theme's or the export's fault; another host's (a font service, an
          // embed) is listed, since the network or that service can be the cause.
          const failure = (url, why) => {
            const u = new URL(url);
            if (u.host === server.host) page.failedRequests.push(`${label}: ${why} ${u.pathname}`);
            else page.otherHosts.push(`${label}: ${why} ${url}`);
          };
          tab.on('response', (r) => r.status() >= 400 && failure(r.url(), r.status()));
          tab.on('requestfailed', (r) => failure(r.url(), r.failure()?.errorText ?? 'failed'));
          const res = await tab.goto(`http://${server.host}${route}`, { waitUntil: 'networkidle', timeout: 60000 }).catch((e) => e);
          if (res instanceof Error) page.pageErrors.push(`${label}: did not load: ${res.message}`);
          else {
            // Scrolled through once, so what loads or appears as it comes into view (pictures, reveals) is drawn.
            await tab
              .evaluate(async () => {
                for (let y = 0; y < document.documentElement.scrollHeight; y += window.innerHeight / 2) {
                  window.scrollTo(0, y);
                  await new Promise((r) => setTimeout(r, 60));
                }
                window.scrollTo(0, 0);
              })
              .catch(() => undefined);
            await tab.waitForLoadState('networkidle').catch(() => undefined);
            // Numbered by route, so / and /home/ never share a file.
            const stem = route.replace(/^\/|\/$/g, '').replace(/[^a-z0-9._-]+/gi, '__') || 'home';
            const file = `${String(routes.indexOf(route) + 1).padStart(2, '0')}-${stem}-${label}.png`;
            const shot = await tab.screenshot({ path: join(dir, file), fullPage: true }).then(
              () => true,
              (e) => page.pageErrors.push(`${label}: no screenshot: ${e.message}`) && false
            );
            if (shot) page.shots[label] = relative(OUT, join(dir, file));
            const wide = await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).catch(() => 0);
            if (wide > 1) page.overflow.push(`${label}: the page is ${wide}px wider than the screen`);
            // The text a reader sees: the skip link, off screen until focused, is not the page's.
            const text = await tab
              .evaluate(() => {
                const body = document.body.cloneNode(true);
                for (const a of body.querySelectorAll('a[href^="#"]')) if (/skip/i.test(a.textContent ?? '')) a.remove();
                return (body.textContent ?? '').trim().length;
              })
              .catch(() => 0);
            if (!text) result.warnings.push(`${route} shows no text at ${label} width.`);
          }
          await context.close();
        }
        for (const e of page.pageErrors) result.errors.push(`${route}: ${e}`);
        for (const e of page.failedRequests) result.errors.push(`${route}: ${e}`);
        for (const e of page.consoleErrors) result.warnings.push(`${route}: console ${e}`);
        for (const e of page.otherHosts) result.warnings.push(`${route}: another host: ${e}`);
        for (const e of page.overflow) result.warnings.push(`${route}: ${e}`);
      }
    } finally {
      server.close();
    }
    for (const e of editorErrors.slice(errorsBefore)) result.errors.push(`Editor: ${e}`);
    write();
  }
  failed = report.cases.some((c) => c.errors.length);
  report.ok = !failed;
} catch (e) {
  report.error = e.message;
  failed = true;
  console.error(e);
} finally {
  report.finishedAt = new Date().toISOString();
  try {
    write();
  } catch (e) {
    failed = true;
    console.error(`No report written: ${e.message}`);
  }
  await browser?.close().catch(() => undefined);
  await app?.close().catch(() => undefined);
}

step('summary');
for (const c of report.cases)
  console.log(
    `  ${c.errors.length ? '✗' : '✓'} ${c.name}: ${c.pages.length} pages, ${c.errors.length} errors, ${c.warnings.length} warnings`
  );
for (const c of report.cases) for (const e of c.errors) console.log(`    ✗ ${c.name}: ${e.split('\n')[0]}`);
console.log(`\nReport: ${join(OUT, 'report.json')}`);
if (!failed) cleanup();
else console.log(`Projects and exports kept in ${WORK}`);
process.exit(failed ? 1 : 0);

/**
 * Make a project through the call New project makes, and wait for its preview to show the page and take the editor's
 * selection: any element, since a kit's first page need not have a heading.
 */
async function makeProject(opts) {
  const res = await win.evaluate((o) => window.builder.projects.create(o), opts);
  if (!res.ok) throw new Error(res.message ?? JSON.stringify(res));
  await win.waitForSelector('.editor');
  const frame = win.frameLocator('.frame-box iframe');
  await frame.locator('body *').first().waitFor({ timeout: 120000 });
  await frame.locator('html[data-so-editing]').waitFor({ state: 'attached', timeout: 60000 });
  await frame.locator('html[data-so-bridge]').waitFor({ state: 'attached', timeout: 60000 });
}

/** The folder of an export that holds its home page: the export itself, or the one folder inside it that does. */
function siteRoot(path) {
  if (existsSync(join(path, 'index.html'))) return path;
  for (const name of readdirSync(path)) {
    const sub = join(path, name);
    if (statSync(sub).isDirectory() && existsSync(join(sub, 'index.html'))) return sub;
  }
  return null;
}

/** Every page of an export, by address: `index.html` files as their folder, other `.html` files as themselves. */
function htmlRoutes(root) {
  const routes = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name !== '_app' && !name.startsWith('.')) walk(path);
        continue;
      }
      if (extname(name) !== '.html' || name === '404.html') continue;
      const rel = relative(root, path).split(sep).join('/');
      routes.push(rel === 'index.html' ? '/' : rel.endsWith('/index.html') ? `/${rel.slice(0, -'index.html'.length)}` : `/${rel}`);
    }
  };
  walk(root);
  return routes.sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b)));
}

/** Serve a static export on a free local port, as a host would: folders by their index.html, pages without .html. */
function serve(root) {
  const types = {
    '.webmanifest': 'application/manifest+json',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.gif': 'image/gif',
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ico': 'image/x-icon',
    '.xml': 'application/xml',
    '.txt': 'text/plain'
  };
  const isFile = (f) => existsSync(f) && statSync(f).isFile();
  const server = createServer((req, res) => {
    let path;
    try {
      path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('Bad address');
      return;
    }
    const file = resolve(root, `.${path}`);
    const inside = file === root || file.startsWith(root + sep);
    // A folder without its slash is redirected to it, as a static host does, so the page's relative addresses resolve.
    if (inside && !path.endsWith('/') && !isFile(file) && isFile(join(file, 'index.html'))) {
      res.writeHead(301, { location: `${path}/` });
      res.end();
      return;
    }
    const candidates = [file, join(file, 'index.html'), `${file}.html`];
    const found = inside && candidates.find(isFile);
    if (!found) {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end(existsSync(join(root, '404.html')) ? readFileSync(join(root, '404.html')) : 'Not found');
      return;
    }
    res.writeHead(200, { 'content-type': types[extname(found)] ?? 'application/octet-stream' });
    res.end(readFileSync(found));
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => done({ host: `127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
}
