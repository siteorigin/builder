// Entry details capture harness: drives the real (built) app through the writer's metadata, the part of an entry that
// is not its text. A blog post's details opened, with a few categories and tags and then with many (the picker, a name
// typed to find, keyboard focus), an article collection's own fields, and a record of twelve fields of every common
// kind, each at the usual width, at a medium window and tall enough to show the whole form. One PNG per state and
// theme. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/post-details.mjs
//
// Each capture is verified after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('entry details capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must name a folder outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-details-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const WIDE = { width: 1440, height: 960 };

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize(WIDE);
await win.waitForSelector('.welcome');
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));

async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(150);
  }
}

const holder = win.locator('.post-writer-holder');
const scroller = win.locator('.post-scroll');
/**
 * Capture in the given themes; `verify` must hold at the moment of capture. The writer by default; `whole` for the
 * window; `tall` for the writer in a window tall enough to show its whole page; `target` for a locator of its own.
 */
async function shot(state, verify, themes = BOTH, { moveMouse = true, whole = false, tall = false, target = null } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(250);
    if (moveMouse) await win.mouse.move(4, 4);
    await pause(200);
    const size = win.viewportSize();
    if (tall) {
      const height = await win.evaluate(() => {
        const page = document.querySelector('.post-page');
        const scroll = document.querySelector('.post-scroll');
        if (!page || !scroll) return 0;
        return Math.ceil(scroll.getBoundingClientRect().top + page.offsetHeight + 120);
      });
      await win.setViewportSize({ width: size.width, height: Math.min(Math.max(height, size.height), 4200) });
      await scroller.evaluate((el) => (el.scrollTop = 0));
      await pause(500);
    }
    if (!(await verify().catch(() => false))) throw new Error(`state "${state}" (${theme}) did not render; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    if (whole) await win.screenshot({ path });
    else await (target ?? holder).screenshot({ path });
    if (tall) {
      await win.setViewportSize(size);
      await pause(400);
    }
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await pause(120);
}

const apply = (operations, label = 'Seed') =>
  win.evaluate(
    async ({ operations, label }) => {
      const r = await window.builder.project.apply({ operations }, { label });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r;
    },
    { operations, label }
  );
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');

// ---- Project and its blog ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1200);
await win.locator('.rail [aria-label="Content"]').click();
await win.locator('.post-writer [data-starter="posts"]').click();
await until(async () => !!(await snapshot()).state.collections.posts, 'the blog');

const termIds = (s, tax) => Object.keys(s.state.collections.posts.settings.taxonomies?.[tax]?.terms ?? {});
const addTerms = async (taxonomyId, labels) => {
  const s = await snapshot();
  const have = termIds(s, taxonomyId);
  const ops = labels
    .filter((l) => !have.includes(slug(l)))
    .map((label) => ({ type: 'collection.createTerm', collectionId: 'posts', taxonomyId, label }));
  if (ops.length) await apply(ops);
};
await addTerms('categories', ['Workshops', 'Studio news', 'Glazes', 'Firing', 'Events', 'Open studio']);
await addTerms('tags', ['beginners', 'celadon', 'cone 10', 'kiln opening', 'studio tour']);

const BODY = [
  'Every firing is a small act of faith. We load the kiln on a Friday afternoon, close the lid, and for two days the work is out of our hands.',
  '### What we changed this time',
  'This month we moved the **celadon** pots to the middle shelf, where the heat is most even, and slowed the last hundred degrees to let the glaze settle. The difference shows in the colour: a deeper, quieter green with far fewer pinholes.',
  '- Middle shelf for anything glazed in celadon',
  '- A slower climb through the last hundred degrees',
  '- Cones on every shelf, not just the top one',
  'If you came to the open studio last weekend, you saw some of these on the front table. The rest go on sale with the spring collection.'
];
let s = await snapshot();
const picture = Object.entries(s.state.assets.assets).find(
  ([, a]) => a?.kind === 'image' || /\.(jpe?g|png|webp)$/i.test(a?.file ?? '')
)?.[0];
await apply([
  {
    type: 'entry.create',
    collectionId: 'posts',
    entryId: 'en_kiln0001',
    title: 'Opening the kiln after the spring glaze firing',
    publishedAt: '2026-11-12',
    authors: [{ credit: 'Mere Tākao' }],
    excerpt: 'What changed in the March firing, and why the celadon came out the way it did.',
    ...(picture ? { featuredImage: picture } : {}),
    terms: { categories: ['glazes', 'firing'], tags: ['celadon', 'cone-10', 'kiln-opening'] },
    body: BODY
  }
]);
await pause(600);

/** Open an entry of a collection in the writer, scrolled to its top. */
async function open(collectionId, title) {
  const back = win.locator('.posts-panel .posts-back');
  if (await back.isVisible().catch(() => false)) {
    await back.click();
    await pause(400);
  }
  const pick = win.locator(`.posts-panel [data-collection="${collectionId}"]`).first();
  if (await pick.isVisible().catch(() => false)) await pick.click();
  await pause(500);
  const row = win.locator('.post-row', { hasText: title }).first();
  await ((await row.locator('.post-open').count()) ? row.locator('.post-open').first() : row).click();
  await until(async () => (await win.locator('.post-title-input').inputValue()) === title, `the writer to show “${title}”`);
  await scroller.evaluate((el) => (el.scrollTop = 0));
  await pause(500);
}
/** The writer's first section (an article's details, a record's Publishing) opened or closed. */
async function details(open) {
  const head = win.locator('.post-page .post-details .section-head').first();
  if (((await head.getAttribute('aria-expanded')) === 'true') !== open) await head.click();
  await pause(400);
  await scroller.evaluate((el) => (el.scrollTop = 0));
  await pause(200);
}
const bodyShows = (text) => async () => (await holder.isVisible()) && (await win.locator('.post-body').innerText()).includes(text);
const termsShow = async () =>
  (await win.locator('.post-page .post-terms').count()) >= 2 && (await win.locator('.post-page .post-terms').first().isVisible());

// ---- A blog post, a few terms ----
await open('posts', 'Opening the kiln after the spring glaze firing');
await shot('post-closed', bodyShows('Every firing'), LIGHT);
await details(true);
await shot('post-few-open', termsShow, LIGHT);
await shot('post-few-tall', termsShow, LIGHT, { tall: true });

// ---- Many terms: 26 categories, 31 tags ----
await addTerms('categories', [
  'Wheel throwing',
  'Hand building',
  'Kiln diaries',
  'Materials',
  'Tools',
  'Students',
  'Exhibitions',
  'Commissions',
  'Behind the scenes',
  'Raku',
  'Stoneware',
  'Porcelain',
  'Earthenware',
  'Surface decoration',
  'Sgraffito',
  'Slip casting',
  'Community',
  'Guest makers',
  'Holiday courses',
  'Kids classes and family days at the studio'
]);
await addTerms('tags', [
  'advanced',
  'glaze recipes',
  'cone 6',
  'reduction',
  'oxidation',
  'tenmoku',
  'shino',
  'ash glaze',
  'crawling',
  'pinholes',
  'crazing',
  'bisque',
  'wedging',
  'centering',
  'trimming',
  'handles',
  'lids',
  'mugs',
  'bowls',
  'plates',
  'vases',
  'teapots',
  'sale',
  'gift ideas',
  'summer',
  'winter'
]);
await apply([
  {
    type: 'entry.update',
    collectionId: 'posts',
    entryId: 'en_kiln0001',
    terms: {
      categories: ['glazes', 'firing', 'kiln-diaries', 'stoneware'],
      tags: ['celadon', 'cone-10', 'kiln-opening', 'reduction', 'bowls']
    }
  }
]);
await pause(800);
s = await snapshot();
console.log('categories:', termIds(s, 'categories').length, 'tags:', termIds(s, 'tags').length);
await details(false);
await details(true);
await shot('post-open', termsShow, BOTH);
await shot('post-tall', termsShow, LIGHT, { tall: true });

// The categories' chooser opened, nothing typed, scrolled into view.
const termsBox = win.locator('.post-page .post-terms').first();
await win.locator('.post-page .post-terms[data-taxonomy="categories"] .post-terms-choose').click();
await termsBox.evaluate((el) => el.scrollIntoView({ block: 'start' }));
await scroller.evaluate((el) => (el.scrollTop -= 60));
await pause(300);
const chooserOpen = async () => await win.locator('.post-page .post-terms[data-taxonomy="categories"] .post-terms-chooser').isVisible();
await shot('post-terms', chooserOpen, LIGHT);
// A name typed to find among many.
const catField = () => win.locator('.post-page .post-terms[data-taxonomy="categories"] .post-terms-chooser input.input');
await catField().fill('gla');
await pause(300);
await shot('post-terms-find', async () => (await catField().inputValue()) === 'gla', LIGHT);
// A name that is not a category yet.
await catField().fill('Pit firing');
await pause(300);
await shot('post-terms-new', async () => (await catField().inputValue()) === 'Pit firing', LIGHT);
await catField().fill('');
// Keyboard focus on a term, the chooser still open.
await win.locator('.post-page .post-terms[data-taxonomy="categories"] input[type="checkbox"]').nth(2).focus();
await win.keyboard.press('Shift+Tab');
await win.keyboard.press('Tab');
await pause(200);
await shot(
  'post-terms-focus',
  () => win.evaluate(() => !!document.activeElement?.matches(':focus-visible') && !!document.activeElement.closest('.post-terms')),
  LIGHT,
  { moveMouse: false }
);
await win.evaluate(() => document.activeElement?.blur());

// ---- An article collection of its own, with fields ----
await apply([
  {
    type: 'collection.create',
    collectionId: 'case-studies',
    name: 'Case studies',
    singularName: 'Case study',
    kind: 'editorial',
    route: '/work/',
    fields: {
      client: { type: 'string', label: 'Client', default: '' },
      sector: { type: 'string', label: 'Sector', default: '' },
      duration: { type: 'string', label: 'Project length', default: '' },
      completed: { type: 'date', label: 'Completed', default: '' },
      website: { type: 'link', label: 'Client website', default: { type: 'none', target: '' } }
    }
  }
]);
await apply([
  {
    type: 'entry.create',
    collectionId: 'case-studies',
    entryId: 'en_case0001',
    title: 'A dinner service for the harbour restaurant',
    authors: [{ credit: 'Mere Tākao' }],
    values: { client: 'The Wharf Kitchen', sector: 'Hospitality', duration: 'Six months', completed: '2026-06-30' },
    body: ['The brief was simple: plates that look like the harbour on a grey morning.']
  }
]);
await pause(600);
await open('case-studies', 'A dinner service for the harbour restaurant');
await details(true);
await shot('article-fields', async () => await win.locator('.post-page .post-custom').isVisible(), LIGHT);
await shot('article-fields-tall', async () => await win.locator('.post-page .post-custom').isVisible(), LIGHT, { tall: true });
await details(false);

// ---- A record of twelve fields ----
await apply([
  {
    type: 'collection.create',
    collectionId: 'courses',
    name: 'Courses',
    singularName: 'Course',
    kind: 'structured',
    route: '/courses/',
    taxonomies: { categories: { label: 'Course types', terms: {} } },
    fields: {
      tutor: { type: 'string', label: 'Tutor', default: '' },
      level: {
        type: 'enum',
        label: 'Level',
        default: 'beginner',
        options: [
          { value: 'beginner', label: 'Beginner' },
          { value: 'intermediate', label: 'Intermediate' },
          { value: 'advanced', label: 'Advanced' }
        ]
      },
      starts: { type: 'date', label: 'Starts', default: '' },
      ends: { type: 'date', label: 'Ends', default: '' },
      sessions: { type: 'number', label: 'Sessions', default: 1, min: 1 },
      price: { type: 'number', label: 'Price (NZD)', default: 0, min: 0 },
      places: { type: 'number', label: 'Places', default: 1, min: 1 },
      room: { type: 'string', label: 'Room', default: '', maxLength: 40 },
      clayIncluded: { type: 'boolean', label: 'Clay and firing included', default: true },
      booking: { type: 'link', label: 'Booking link', default: { type: 'none', target: '' } },
      bring: { type: 'string', label: 'What to bring', default: '', multiline: true, maxLength: 240 },
      related: { type: 'reference', label: 'Related posts', collection: 'posts', multiple: true, default: [] }
    }
  }
]);
await apply([
  ...['Evening classes', 'Weekend intensives', 'Kids and families', 'Private lessons'].map((label) => ({
    type: 'collection.createTerm',
    collectionId: 'courses',
    taxonomyId: 'categories',
    label
  })),
  {
    type: 'entry.create',
    collectionId: 'courses',
    entryId: 'en_course001',
    title: 'Wheel throwing for beginners',
    excerpt: 'Six Tuesday evenings at the wheel, from centring your first lump of clay to trimming a set of bowls.',
    values: {
      tutor: 'Mere Tākao',
      level: 'beginner',
      starts: '2027-02-02',
      ends: '2027-03-09',
      sessions: 6,
      price: 420,
      places: 8,
      room: 'The wheel room',
      bring: 'An apron or old clothes, a towel, and short fingernails. We supply the clay, tools and glazes.',
      related: ['en_kiln0001']
    },
    terms: { categories: ['evening-classes'] },
    body: ['A gentle start on the wheel. Each week builds on the last, and by the end you take home a set of glazed bowls.']
  }
]);
await pause(800);
const recordShows = async () =>
  (await win.locator('.post-page .post-record').isVisible()) && (await win.locator('.post-page .entry-value').count()) >= 12;
await open('courses', 'Wheel throwing for beginners');
await shot('record', recordShows, BOTH);
await shot('record-tall', recordShows, LIGHT, { tall: true });

// ---- A medium window ----
await win.setViewportSize({ width: 1180, height: 820 });
await pause(600);
await shot('record-1180', recordShows, LIGHT, { whole: true });
await open('posts', 'Opening the kiln after the spring glaze firing');
await details(true);
await shot('post-open-1180', termsShow, LIGHT, { whole: true });
await win.setViewportSize({ width: 960, height: 900 });
await pause(600);
await scroller.evaluate((el) => (el.scrollTop = 0));
await shot('post-open-960', termsShow, LIGHT, { whole: true });
await win.setViewportSize(WIDE);
await pause(500);

if (errors.length) console.log('page errors:', errors.join('\n'));
await app.close();
rmSync(WORK, { recursive: true, force: true });
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`wrote ${written.length} captures; ${files.length} PNGs in ${OUT}`);
