// Design capture harness for the posts import review: choosing a WordPress export or a folder of Markdown posts in
// Content's Import dialog (#3695), the review of what will come in (posts, pages, pictures, terms, problems), the offer to replace
// untouched starter pages, the import in progress, and the finished, partly finished and failed states. Drives the
// real built app in light and dark and writes one PNG per state and theme. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/post-import-review.mjs
//
// The exports go through the app's own seams: real files answered to the Import dialog's choosers, read by
// project.reviewContentImport. The slow and failing states hold or refuse the main process's own handlers for one call.
// Each capture is verified after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`, cropped to the dialog unless they say otherwise.
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { answerChoosers, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('post import review capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'post-import-review');
mkdirSync(OUT, { recursive: true });
const THEMES = ['light', 'dark'];
const ONLY = process.env.DESIGN_STATES ? new Set(process.env.DESIGN_STATES.split(',')) : null;
const POSTS_FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'unit', 'fixtures', 'posts-import');
const STARTER = resolve('tests/fixtures/sample-photos');

const { WORK, cleanup } = scratch('post-import-review');
const { app, win, errors } = await launch(WORK);
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const modal = win.locator('.modal');

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}
/**
 * Capture a state once `check` (a locator or a selector in the dialog) is visible. `window: true` captures the whole
 * window; `clip` a box of it ({ x, y, width, height }).
 */
async function shot(state, check, { themes = THEMES, window = false, clip } = {}) {
  if (ONLY && !ONLY.has(state)) return;
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(4, 4);
    await pause(200);
    const target = typeof check === 'string' ? modal.locator(check).first() : check;
    const visible = await target.isVisible().catch(() => false);
    if (!visible) {
      await win.screenshot({ path: join(OUT, `debug-${state}--${theme}.png`) }).catch(() => {});
      throw new Error(`state "${state}" (${theme}) did not render its check; refusing to write (see debug-${state}--${theme}.png)`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    if (clip) await win.screenshot({ path, clip });
    else if (window) await win.screenshot({ path });
    else await modal.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}
const closeModal = async () => {
  await win.keyboard.press('Escape');
  await modal.waitFor({ state: 'detached', timeout: 10000 });
  await pause(200);
};

/** Hold or replace one main-process handler for the next call: `mode` 'hold' waits until released, 'fail' refuses. */
async function wrapHandler(channel, mode, value) {
  await app.evaluate(
    ({ ipcMain }, { channel, mode, value }) => {
      const handlers = ipcMain._invokeHandlers;
      const orig = globalThis.__captureOrig?.[channel] ?? handlers?.get?.(channel);
      if (!orig) throw new Error(`cannot reach the ${channel} handler`);
      globalThis.__captureOrig = { ...(globalThis.__captureOrig ?? {}), [channel]: orig };
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, ...args) => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, orig);
        if (mode === 'fail') return value;
        await new Promise((r) => (globalThis.__captureRelease = r));
        return orig(event, ...args);
      });
    },
    { channel, mode, value }
  );
}
const release = () => app.evaluate(() => globalThis.__captureRelease?.());

// ---- Fixtures ----
const photo = async (file, src, width) => {
  mkdirSync(dirname(file), { recursive: true });
  await sharp(join(STARTER, `${src}.jpg`))
    .resize({ width })
    .jpeg({ quality: 82 })
    .toFile(file);
};
const wp = join(WORK, 'wordpress');
cpSync(join(POSTS_FIXTURES, 'wordpress'), wp, { recursive: true });
await photo(join(wp, 'uploads/2019/03/loaf.jpg'), 'kitchen', 1600);
await photo(join(wp, 'uploads/2019/03/snow.jpg'), 'dining', 1200);
await photo(join(wp, 'uploads/2019/04/tart.png'), 'reading', 800);
const md = join(WORK, 'markdown');
cpSync(join(POSTS_FIXTURES, 'markdown'), md, { recursive: true });
await photo(join(md, 'images/oven.png'), 'studio', 900);
await photo(join(md, 'winter-hours/snow.jpg'), 'hero', 700);

// A large export of a whole site: 26 posts (some drafts, long titles, many terms), a custom post type, a front page,
// a page the starter has (/about/) and one it has not, pictures found and missing, links to the old site.
const big = join(WORK, 'big-export');
mkdirSync(big, { recursive: true });
await photo(join(big, 'uploads/2023/01/starter.jpg'), 'kitchen', 1400);
await photo(join(big, 'uploads/2023/02/aroha.jpg'), 'person-1', 900);
const base = readFileSync(join(wp, 'export.xml'), 'utf8');
const head = base.slice(0, base.indexOf('<item>'));
const titles = [
  'Sourdough starter: a beginner’s guide to keeping it alive through winter',
  'Our new rye loaf',
  'Market day at the riverside',
  'Closed for the public holiday',
  'Meet Aroha, our new pastry chef',
  'Why we stopped using palm oil',
  'Croissant lamination, step by step',
  'The bakery turns ten',
  'Gluten-free trials',
  'Autumn menu',
  'Spring menu',
  'Coffee pairing evening',
  'Kids’ baking class',
  'Supplier spotlight: Kōwhai Mill',
  'Behind the counter',
  'Wholesale orders now open',
  'Christmas cake pre-orders',
  'Hot cross buns are back',
  'Our compost programme',
  'New opening hours',
  'Pie week',
  'A visit from the food critic',
  'Bread for the food bank',
  'How we shape baguettes',
  'Summer berry tarts',
  'Thank you, Riverside'
];
const item = ({ title, link, id, date, slug, status = 'publish', type = 'post', body, cats = [], tags = [] }) => `<item>
<title><![CDATA[${title}]]></title>
<link>${link}</link>
${date ? `<pubDate>${date.toUTCString()}</pubDate>` : ''}
<dc:creator><![CDATA[sam]]></dc:creator>
<content:encoded><![CDATA[${body}]]></content:encoded>
<wp:post_id>${id}</wp:post_id>
${date ? `<wp:post_date><![CDATA[${date.toISOString().slice(0, 19).replace('T', ' ')}]]></wp:post_date>` : ''}
<wp:post_name><![CDATA[${slug}]]></wp:post_name>
<wp:status><![CDATA[${status}]]></wp:status>
<wp:post_type><![CDATA[${type}]]></wp:post_type>
${cats.map((c) => `<category domain="category" nicename="${c.toLowerCase()}"><![CDATA[${c}]]></category>`).join('\n')}
${tags.map((c) => `<category domain="post_tag" nicename="${c}"><![CDATA[${c}]]></category>`).join('\n')}
</item>`;
const items = titles.map((t, i) => {
  const date = new Date(Date.UTC(2023, 0, 1 + i * 13));
  const slug = t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const pics =
    i === 0
      ? '<p><img src="https://riverside.example/wp-content/uploads/2023/01/starter.jpg" alt="A jar of starter"></p>'
      : i === 4
        ? '<p><img src="https://riverside.example/wp-content/uploads/2023/02/aroha.jpg" alt="Aroha"></p><p><img src="https://riverside.example/wp-content/uploads/2023/02/aroha-kitchen.jpg" alt="In the kitchen"></p>'
        : i === 9
          ? '<p><img src="https://riverside.example/wp-content/uploads/2023/05/autumn-menu.jpg" alt="The autumn menu"></p>'
          : '';
  const links =
    i % 5 === 2
      ? '<p>See <a href="https://riverside.example/order-online/">order online</a> or <a href="https://riverside.example/shop/gift-cards/">gift cards</a>.</p>'
      : '';
  return item({
    title: t,
    link: `https://riverside.example/${date.toISOString().slice(0, 7).replace('-', '/')}/${slug}/`,
    id: 100 + i,
    date,
    slug,
    status: i % 7 === 3 ? 'draft' : 'publish',
    body: `<p>${t}. A short note from the bakery.</p>${pics}${links}`,
    cats: i % 3 === 0 ? ['News'] : i % 3 === 1 ? ['Workshops', 'Events'] : ['Menu'],
    tags: i % 4 === 0 ? ['bread', 'sourdough', 'winter'] : i % 4 === 1 ? ['pastry'] : []
  });
});
const recipes = ['Country loaf', 'Brown butter shortbread', 'Rhubarb galette'].map((t, i) =>
  item({
    title: t,
    link: `https://riverside.example/recipes/${t.toLowerCase().replace(/[^a-z0-9]+/g, '-')}/`,
    id: 300 + i,
    date: new Date(Date.UTC(2024, 2, 1 + i * 7)),
    slug: t.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    type: 'recipe',
    body: `<p>${t}.</p>`
  })
);
const pages = [
  item({
    title: 'Welcome to Riverside Bakery',
    link: 'https://riverside.example/',
    id: 400,
    slug: 'home',
    type: 'page',
    body: '<p>Bread and cakes, baked every morning by the river.</p>'
  }),
  item({
    title: 'About the bakery',
    link: 'https://riverside.example/about/',
    id: 401,
    slug: 'about',
    type: 'page',
    body: '<p>We have baked by the river since 2016.</p>'
  }),
  item({
    title: 'Wholesale',
    link: 'https://riverside.example/wholesale/',
    id: 402,
    slug: 'wholesale',
    type: 'page',
    body: '<p>Bread for cafés and restaurants.</p>'
  })
];
writeFileSync(
  join(big, 'riverside-bakery.WordPress.2026-11-26.xml'),
  `${head}${[...items, ...recipes, ...pages].join('\n')}\n</channel>\n</rss>\n`
);
const bigXml = join(big, 'riverside-bakery.WordPress.2026-11-26.xml');
const notXml = join(WORK, 'not-an-export.xml');
writeFileSync(notXml, '<html><body>This is a saved web page, not a WordPress export.</body></html>');

// ---- Project ----
// The review needs the project, not its preview: waiting for the editor alone keeps a busy machine's slow preview out of it.
const made = await win.evaluate((o) => window.builder.projects.create(o), {
  name: 'Riverside Bakery',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});
if (!made.ok) throw new Error(`project creation failed: ${made.message ?? JSON.stringify(made)}`);
await win.waitForSelector('.editor', { timeout: 90000 });
await pause(1500);
const openTab = async (label) => {
  const b = win.locator(`.rail [aria-label="${label}"]`);
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await pause(400);
};
await openTab('Content');
const panel = win.locator('.posts-panel');
const importDialog = win.getByRole('dialog', { name: 'Import', exact: true });
/** Import, from the head's Import… while there is no collection yet, or the collection's options once there is. */
async function openImport() {
  const headBtn = panel.getByTestId('posts-import');
  if (await headBtn.isVisible().catch(() => false)) await headBtn.click();
  else {
    await panel
      .getByRole('button', { name: / options$/ })
      .first()
      .click();
    await win.getByRole('menuitem', { name: /^Import…/ }).click();
  }
  await importDialog.waitFor({ timeout: 10000 });
  await pause(250);
}
/** Import, then its chooser for what `answer` gives (a file, or a folder), and the review that takes its place. */
async function reviewPosts(answer, { wait = true } = {}) {
  await answerChoosers(app, [answer]);
  await openImport();
  await importDialog.getByRole('button', { name: answer.selection === 'folder' ? 'Choose a folder…' : 'Choose a file…' }).click();
  if (wait) {
    await importDialog.waitFor({ state: 'detached', timeout: 60000 });
    await modal.waitFor({ timeout: 60000 });
    await pause(400);
  }
}
const toast = win.locator('.toast').last();
const dismissToasts = async () => {
  for (const b of await win.locator('.toast .toast-dismiss, .toast [aria-label="Dismiss"]').all()) await b.click().catch(() => {});
  await pause(300);
};

// ---- Choosing the source: Import, before anything is chosen ----
await openImport();
await shot('source-dialog', importDialog);
await win.keyboard.press('Escape');
await importDialog.waitFor({ state: 'detached' });
await pause(200);

// ---- Reading the export: Import says so until the review takes its place ----
await wrapHandler('project:reviewContentImport', 'hold');
await reviewPosts({ dialog: 'open', selection: 'file', paths: [bigXml] }, { wait: false });
await importDialog.getByText('Reading…').waitFor({ timeout: 10000 });
await pause(300);
await shot('reading', importDialog);
await release();
await importDialog.waitFor({ state: 'detached', timeout: 60000 });
await modal.waitFor({ timeout: 60000 });
await pause(500);

// ---- The large review ----
await shot('review-large', '[data-testid="post-import-row"]');
await shot('review-large-window', '[data-testid="post-import-row"]', { themes: ['light'], window: true });
await modal.locator('.modal-body').evaluate((b) => b.scrollTo(0, b.scrollHeight));
await pause(300);
await shot('review-large-end', '[data-testid="post-import-row"]', { themes: ['light'] });
await modal.locator('.modal-body').evaluate((b) => b.scrollTo(0, 0));
// The starter's About page offered to be replaced.
const starters = modal.getByTestId('post-import-starter-pages');
if (await starters.count()) {
  await starters
    .getByRole('radio', { name: /Replace the starter/ })
    .first()
    .click();
  await modal
    .getByText(/takes the place of the starter/)
    .first()
    .waitFor({ timeout: 30000 });
  await pause(400);
  await starters.scrollIntoViewIfNeeded();
  await shot('review-starter-replace', starters, { themes: ['light', 'dark'] });
}
// A custom post type ticked: the review waits for Update review.
const types = modal.getByTestId('post-import-types');
if (await types.count()) {
  await types.getByRole('checkbox').last().click();
  await pause(250);
  await shot('review-types-changed', '[data-testid="post-import-types-apply"]', { themes: ['light'] });
  await types.getByRole('checkbox').last().click();
  await pause(250);
}
// Importing: held while the project saves.
await wrapHandler('project:commitPostImport', 'hold');
await modal.getByTestId('post-import-confirm').click();
const importingButton = modal.getByTestId('post-import-confirm').filter({ hasText: 'Importing…' });
await importingButton.waitFor({ timeout: 10000 });
await pause(300);
await shot('importing', importingButton, { themes: ['light'] });
await release();
await modal.waitFor({ state: 'detached', timeout: 60000 }).catch(() => {});
await pause(800);
// Done: the notice with its Undo, over the first post.
if (await modal.isVisible().catch(() => false)) {
  await shot('result-large', '.import-result-lead');
  await closeModal();
} else {
  await toast.waitFor({ timeout: 10000 });
  await shot('done-toast', toast, { window: true });
}
await dismissToasts();

// ---- The same export again: everything is already here ----
await openTab('Content');
await reviewPosts({ dialog: 'open', selection: 'file', paths: [bigXml] });
await shot('review-again', '[data-testid="post-import-existing-count"]');
const update = modal.getByTestId('post-import-update');
if (await update.count()) {
  await update.click();
  await pause(400);
  await shot('review-again-update', '[data-testid="post-import-existing-count"]');
}
await closeModal();
// Undo the import so the rest starts from the starter's site.
await win.evaluate(() => window.builder.project.undo());
await pause(1000);

// ---- The small WordPress export: posts to check, missing pictures, a picture to download ----
await reviewPosts({ dialog: 'open', selection: 'file', paths: [join(wp, 'export.xml')] });
await shot('review-wordpress', '[data-testid="post-import-row"]');
const missing = modal.locator('.post-import-missing > summary');
if (await missing.count()) {
  await missing.click();
  await pause(250);
}
await closeModal();

// ---- Markdown ----
await reviewPosts({ dialog: 'open', selection: 'folder', paths: [md] });
await shot('review-markdown', '[data-testid="post-import-row"]');
await closeModal();

// ---- Blocked: a page already holds /blog/, where a new Posts collection would go ----
const blocker = await win.evaluate(() =>
  window.builder.project.apply({ operations: [{ type: 'page.create', title: 'Blog', route: '/blog/' }] }, { label: 'Add Blog page' })
);
if (!blocker.ok) throw new Error(`could not add the blocking page: ${blocker.error?.message}`);
await reviewPosts({ dialog: 'open', selection: 'file', paths: [join(wp, 'export.xml')] });
await shot('review-blocked', '[data-testid="post-import-problems"]');
await closeModal();
await win.evaluate(() => window.builder.project.undo());
await pause(800);

// ---- Narrow window ----
await win.setViewportSize({ width: 640, height: 760 });
await pause(300);
await reviewPosts({ dialog: 'open', selection: 'file', paths: [bigXml] });
await shot('review-narrow', '[data-testid="post-import-row"]', { window: true });
await closeModal();
await win.setViewportSize({ width: 1440, height: 900 });
await pause(300);

// ---- Failed: a file that is not an export, named in Import, and an import the project refuses to save ----
await reviewPosts({ dialog: 'open', selection: 'file', paths: [notXml] }, { wait: false });
await importDialog.getByTestId('import-message').waitFor({ timeout: 30000 });
await pause(400);
await shot('read-failed', importDialog);
await win.keyboard.press('Escape');
await importDialog.waitFor({ state: 'detached' });
await reviewPosts({ dialog: 'open', selection: 'file', paths: [join(wp, 'export.xml')] });
await wrapHandler('project:commitPostImport', 'fail', {
  ok: false,
  message: 'The posts could not be imported: the project could not be saved. Check that there is space on the disk, then try again.'
});
await modal.getByTestId('post-import-confirm').click();
await win.locator('.toast').first().waitFor({ timeout: 30000 });
await pause(400);
await shot('import-failed', win.locator('.toast').last(), { window: true });
await dismissToasts();

// ---- Imported, with a picture the library refuses: the dialog stays to list what was not added ----
const wpBroken = join(WORK, 'wordpress-broken');
cpSync(wp, wpBroken, { recursive: true });
writeFileSync(join(wpBroken, 'uploads/2019/04/tart.png'), 'not really a png');
await reviewPosts({ dialog: 'open', selection: 'file', paths: [join(wpBroken, 'export.xml')] });
await modal.getByTestId('post-import-confirm').click();
await modal.getByRole('heading', { name: /^Imported/ }).waitFor({ timeout: 60000 });
await pause(600);
await shot('result-partial', '[data-testid="post-import-result-lead"]');
await shot('result-partial-window', '[data-testid="post-import-result-lead"]', { themes: ['light'], window: true });
await closeModal();

// ---- Verify ----
await app.close();
const pngs = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('debug-'));
const missingFiles = written.filter((p) => !pngs.includes(p.split('/').pop()));
if (missingFiles.length) throw new Error(`missing captures: ${missingFiles.join(', ')}`);
if (errors.length) console.log('page errors:', errors);
console.log(`${written.length} captures in ${OUT}`);
cleanup?.();
rmSync(WORK, { recursive: true, force: true });
