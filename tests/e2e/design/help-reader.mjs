// Design capture for the Studio Help reader (#5809, #6109): how a reader finds the answer they chose. Opt-in only, never
// part of `npm run test:e2e`, and it needs no build of the app:
//
//   DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/help-reader.mjs
//
// The reader runs alone in Chromium with the editor's stylesheets, as the browser test does (help-reader-browser.test.ts),
// reading the real articles in documentation/ through the app's own corpus reader, compiler and keyword search behind a
// stand-in bridge, opened from a project (so a section offers where it can take the person). Every state is reached the
// way a person reaches it: choosing a topic, following a link in an article, going Back. Each capture checks that focus
// is on the heading asked for and throws rather than write anything else. Files are `{state}--{theme}.png`, cropped to
// the dialog with a margin; `landings.json` records where each requested heading sits under the top of the page.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('help reader capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'help-reader');
mkdirSync(OUT, { recursive: true });
const SITE = 'http://help-reader.test';
const src = (path) => JSON.stringify(resolve('src', path));

const ENTRY = `
import ${src('renderer/src/styles/index.css')};
import { createElement as h, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { readHelpCorpus } from ${src('shared/help-docs/corpus')};
import { compileHelp } from ${src('shared/help-docs/bundle')};
import { listHelpSections, readHelpSection } from ${src('shared/help-docs/reader')};
import { searchHelp } from ${src('shared/help-docs/search')};
import { HelpReader } from ${src('renderer/src/components/StudioHelp')};
import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};
import { followEditorLocale, useI18n } from ${src('renderer/src/lib/i18n')};
import { useStore } from ${src('renderer/src/store')};

const sources = import.meta.glob('/documentation/**/*.md', { query: '?raw', import: 'default', eager: true });
const corpus = readHelpCorpus(Object.entries(sources).map(([path, source]) => ({ path: path.replace('/documentation/', ''), source })));
if (corpus.problems.length) throw new Error('Help has problems: ' + JSON.stringify(corpus.problems));
const bundle = compileHelp(corpus);
answers['help.list'] = (locale) => ({ status: 'ok', sections: listHelpSections(bundle.content, locale) });
answers['help.read'] = (ref, locale) => {
  const r = readHelpSection(bundle.content, ref, locale);
  return r.status === 'ok' ? r : { status: 'missing', ref };
};
answers['help.search'] = ({ text, locale, limit }) => ({ status: 'ok', hits: searchHelp(bundle, { text, locale, limit }) });
answers['help.cancelSearch'] = () => true;
followEditorLocale();
// Opened in a project open on this computer, as the editor opens it.
useStore.setState({ snapshot: { workspaceKey: 'w#1' }, remote: { phase: 'idle' } });
window.openHelp = (ref) => useStore.setState({ modal: { kind: 'help', ref } });
function App() {
  useI18n('app');
  const modal = useStore((s) => s.modal);
  return h(Fragment, null, h('main', { className: 'capture-ground' }), modal?.kind === 'help' && h(HelpReader, { start: modal.ref, here: { surface: 'project' } }), h(ConfirmHost));
}
createRoot(document.getElementById('root')).render(h(App));
window.ready = true;
`;

const ACTIONS = `export async function importIntoSite() { return 'gone'; }`;

const BRIDGE = `
  const answers = {};
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' ? () => {} : Promise.resolve(answers[path] ? answers[path](...args) : undefined))
  });
  window.answers = answers;
  window.builder = any('');
`;

const out = await build({
  configFile: false,
  root: process.cwd(),
  logLevel: 'silent',
  resolve: {
    alias: Object.fromEntries(
      ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
    )
  },
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [
    {
      name: 'help-reader-capture',
      enforce: 'pre',
      resolveId: (id, importer) =>
        id === '\0entry' ? id : id === './actions' && importer?.endsWith('help-destinations.ts') ? '\0actions' : null,
      load: (id) => (id === '\0entry' ? ENTRY : id === '\0actions' ? ACTIONS : null)
    }
  ],
  build: {
    write: false,
    minify: false,
    modulePreload: false,
    cssCodeSplit: false,
    rolldownOptions: {
      input: '\0entry',
      output: {
        format: 'es',
        entryFileNames: 'app.js',
        assetFileNames: 'assets/[name][extname]',
        chunkFileNames: 'chunks/[name]-[hash].js'
      }
    }
  }
});
const files = new Map();
for (const o of (Array.isArray(out) ? out[0] : out).output) files.set(o.fileName, o.type === 'chunk' ? o.code : o.source);
const sheets = [...files.keys()].filter((f) => f.endsWith('.css'));
const TYPES = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };

const browser = await chromium.launch({ headless: true });
const errors = [];
const written = [];
const landings = {};

/** A fresh window of `width` × `height` in `theme`, with Help open on the topics. */
async function open(width, height, theme) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, reducedMotion: 'reduce' });
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(`${SITE}/**`, (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path)
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        // The editor's layer order comes first, as its own entry declares it: in this bundle a component's styles can
        // come before index.css, which would otherwise rank the components layer lowest.
        body: `<!doctype html><html lang="en" dir="ltr" data-appearance="${theme}"><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;</style>${sheets.map((s) => `<link rel="stylesheet" href="/${s}">`).join('')}<style>body{margin:0;background:var(--bg)}.capture-ground{position:fixed;inset:0;background:var(--bg)}</style><body><div id="root"></div><script>${BRIDGE}</script><script type="module" src="/app.js"></script>`
      });
    const body = files.get(path);
    return body === undefined
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: TYPES[path.split('.').pop()] ?? 'application/octet-stream', body: Buffer.from(body) });
  });
  await page.goto(`${SITE}/`);
  await page.waitForFunction('window.ready === true');
  await page.evaluate('window.openHelp()');
  const help = page.getByRole('dialog', { name: 'Studio Help' });
  await help.waitFor();
  await page.locator('.help-search input').waitFor();
  return { context, page, help, theme };
}

/** What has focus, by the words it is named by (what is hidden from assistive technology left out): a heading `# `. */
const focused = (page) =>
  page.evaluate(() => {
    const e = document.activeElement;
    if (!e) return '';
    if (e.tagName === 'INPUT') return '? ' + e.ariaLabel;
    const named = e.cloneNode(true);
    for (const hidden of named.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
    return (/^H[1-6]$/.test(e.tagName) ? '# ' : '') + named.textContent;
  });

/** Waits for focus to be `want`, then lets the page settle. */
async function landed(page, want) {
  const end = Date.now() + 8000;
  let now = '';
  while (Date.now() < end) {
    now = await focused(page);
    if (now === want) break;
    await page.waitForTimeout(50);
  }
  if (now !== want) throw new Error(`focus is on "${now}", not "${want}"; refusing to write`);
  await page.waitForTimeout(250);
}

/** Where the heading with focus sits under the top of the scrolled page, and how far the page is scrolled. */
const position = (page) =>
  page.evaluate(() => {
    const b = document.querySelector('.modal-body');
    const e = document.activeElement;
    return {
      heading: e.textContent,
      fromTop: Math.round(e.getBoundingClientRect().top - b.getBoundingClientRect().top),
      scrollTop: Math.round(b.scrollTop)
    };
  });

/** Writes the dialog with a margin of the window around it. */
async function shot(w, state) {
  const { page, theme } = w;
  await page.mouse.move(2, 2);
  await page.waitForTimeout(120);
  if (!(await w.help.isVisible())) throw new Error(`state "${state}" has no Help dialog; refusing to write`);
  const box = await page.locator('.modal').boundingBox();
  const size = page.viewportSize();
  const x = Math.max(0, Math.floor(box.x - 24));
  const y = Math.max(0, Math.floor(box.y - 24));
  const clip = {
    x,
    y,
    width: Math.min(size.width - x, Math.ceil(box.width + 48)),
    height: Math.min(size.height - y, Math.ceil(box.height + 48))
  };
  const path = join(OUT, `${state}--${theme}.png`);
  await page.screenshot({ path, clip });
  written.push(path);
  if ((await page.evaluate(() => document.activeElement?.tagName ?? '')).match(/^H[1-6]$/))
    landings[`${state}--${theme}`] = await position(page);
  console.log('wrote', path);
}

const link = (w, name) => w.help.getByRole('link', { name, exact: true }).first();
const back = async (w) => {
  await w.help.getByRole('button', { name: /^(Back|All topics)$/ }).click();
};

const GUIDE = 'New chat, Branch and Saved versions';
const WP = 'Import a WordPress site';

// ---- The default window, light: the topics, each answer of the short guide, the guide from its start, and the
// longer guide's answers, an inline link and the way back. ----
{
  const w = await open(1440, 900, 'light');
  await landed(w.page, '? Search Help');
  await shot(w, 'topics');

  for (const [name, state] of [
    ['Saved versions', 'guide-saved-versions'],
    ['Branch', 'guide-branch'],
    ['New chat', 'guide-new-chat']
  ]) {
    await link(w, name).click();
    await landed(w.page, `# ${name}`);
    await shot(w, state);
    await back(w);
    await landed(w.page, name);
  }
  // The way back lands on the link that was followed, on the topics.
  await shot(w, 'topics-back');

  await link(w, GUIDE).click();
  await landed(w.page, `# ${GUIDE}`);
  await shot(w, 'guide-start');
  await back(w);
  await landed(w.page, GUIDE);

  for (const [name, state] of [
    ['Bring the pictures too', 'wp-pictures'],
    ['Keep a collection in step with the site', 'wp-connected'],
    ['Which file to choose', 'wp-file-types']
  ]) {
    await link(w, name).click();
    await landed(w.page, `# ${name}`);
    await shot(w, state);
    await back(w);
    await landed(w.page, name);
  }

  // Reading the longer guide from its start, part way down it, then following a link in its words and coming back.
  await link(w, WP).click();
  await landed(w.page, `# ${WP}`);
  await shot(w, 'wp-start');
  await w.page.evaluate(() => {
    const b = document.querySelector('.modal-body');
    const h = [...b.querySelectorAll('h4')].find((x) => x.textContent === 'Import into this project');
    b.scrollTop += h.getBoundingClientRect().top - b.getBoundingClientRect().top + 160;
  });
  await w.page.waitForTimeout(200);
  await shot(w, 'wp-reading');
  await w.page.evaluate(() => (document.querySelector('.modal-body').scrollTop = 0));
  await w.page.waitForTimeout(150);
  await link(w, 'add it to a project you already have').click();
  await landed(w.page, '# Import into this project');
  await shot(w, 'wp-inline-link');
  await back(w);
  await landed(w.page, 'add it to a project you already have');
  await shot(w, 'wp-inline-back');

  // Opened at a section, scrolled up to the guide's opening words, and the link there to the same section followed:
  // Back comes back to that link, not to the topics.
  await back(w);
  await landed(w.page, WP);
  await link(w, 'Import into this project').click();
  await landed(w.page, '# Import into this project');
  await w.page.evaluate(() => (document.querySelector('.modal-body').scrollTop = 0));
  await w.page.waitForTimeout(150);
  await link(w, 'add it to a project you already have').click();
  await landed(w.page, '# Import into this project');
  await back(w);
  await landed(w.page, 'add it to a project you already have');
  await shot(w, 'wp-same-link-back');
  await back(w);
  await landed(w.page, 'Import into this project');

  // Searching, and a result opened from it.
  await w.page.locator('.help-search input').fill('pictures');
  await w.help.locator('.help-results [data-help-link]').first().waitFor();
  await w.page.waitForTimeout(200);
  await shot(w, 'search');
  await w.help.locator('.help-results [data-help-link]').first().click();
  await landed(w.page, '# Bring the pictures too');
  await shot(w, 'search-result');
  await w.context.close();
}

// ---- By keyboard, light: a topic chosen with Enter, where the focus ring shows. ----
{
  const w = await open(1440, 900, 'light');
  await landed(w.page, '? Search Help');
  await link(w, 'Branch').focus();
  await w.page.keyboard.press('Enter');
  await landed(w.page, '# Branch');
  await shot(w, 'keyboard-branch');
  await w.context.close();
}

// ---- The default window, dark: the topics and one answer of each guide. ----
{
  const w = await open(1440, 900, 'dark');
  await landed(w.page, '? Search Help');
  await shot(w, 'topics');
  await link(w, 'Saved versions').click();
  await landed(w.page, '# Saved versions');
  await shot(w, 'guide-saved-versions');
  await back(w);
  await landed(w.page, 'Saved versions');
  await link(w, 'Bring the pictures too').click();
  await landed(w.page, '# Bring the pictures too');
  await shot(w, 'wp-pictures');
  await w.context.close();
}

// ---- A compact window, dark: an answer from each guide. ----
{
  const w = await open(1100, 700, 'dark');
  await landed(w.page, '? Search Help');
  await link(w, 'Saved versions').click();
  await landed(w.page, '# Saved versions');
  await shot(w, 'compact-saved-versions');
  await back(w);
  await landed(w.page, 'Saved versions');
  await link(w, 'Which file to choose').click();
  await landed(w.page, '# Which file to choose');
  await shot(w, 'compact-wp-file-types');
  await w.context.close();
}

await browser.close();
writeFileSync(join(OUT, 'landings.json'), JSON.stringify(landings, null, 2) + '\n');
if (errors.length) throw new Error(`the page reported errors:\n${errors.join('\n')}`);
console.log(`help reader capture: ${written.length} images in ${OUT}`);
for (const [state, at] of Object.entries(landings))
  console.log(`  ${state}: "${at.heading}" ${at.fromTop}px under the top, scrolled ${at.scrollTop}px`);
