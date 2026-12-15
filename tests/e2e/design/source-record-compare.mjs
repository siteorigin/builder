// Design capture for how an author compares a source's records with the entries Studio will make of them (#6233): the
// Sample a Ghost source's Test shows, read record by record. Opt-in only, never part of `npm run test:e2e`, and it never
// saves a source:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/source-record-compare.mjs
//
// An empty Posts collection is connected to a Ghost site this script serves on 127.0.0.1: five posts, a short one, a long
// one with a full HTML body and no image description, one with no canonical address or search description, and the
// search settings read. The review exercise from #6233 is walked through: open two records, find the second's image
// description, go to where it is read, change it, come back, test again, then look at why the third has no canonical
// address. Captured at a 1100 × 700 laptop window and a 1440 × 900 display, light and dark. Each capture checks its own
// marker is on screen and throws rather than write an image of anything else. Files are `{state}--{size}--{theme}.png`.
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createProject, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('source record compare capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'source-record-compare');
mkdirSync(OUT, { recursive: true });
const PHOTOS = resolve('tests/fixtures/sample-photos');
const LAPTOP = { width: 1100, height: 700 };
const DISPLAY = { width: 1440, height: 900 };

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const photo = /^\/journal\/content\/images\/2026\/\d\d\/([a-z0-9-]+\.jpg)$/.exec(url.pathname);
  if (photo) {
    try {
      const bytes = readFileSync(join(PHOTOS, photo[1]));
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      return res.end(bytes);
    } catch {
      res.writeHead(404);
      return res.end();
    }
  }
  if (url.pathname === '/journal/ghost/api/content/posts/') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ posts: POSTS, meta: { pagination: { page: 1, limit: 100, pages: 1, total: POSTS.length } } }));
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ errors: [{ message: 'Resource not found' }] }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${server.address().port}/journal`;

const person = (name, slug) => ({ id: `a-${slug}`, name, slug, profile_image: null, url: `${SITE}/author/${slug}/` });
const tag = (name) => ({ id: `t-${name}`, name, slug: name.toLowerCase().replace(/\s+/g, '-'), visibility: 'public' });
const post = (n, p) => ({
  id: `6743f0c2a9b1e40001d${String(500 + n).padStart(5, '0')}`,
  uuid: `0c548f20-7c63-4451-aa07-${String(500 + n).padStart(12, '0')}`,
  comment_id: `6743f0c2a9b1e40001d${String(500 + n).padStart(5, '0')}`,
  feature_image_caption: null,
  featured: false,
  visibility: 'public',
  created_at: p.published_at,
  reading_time: 1,
  og_image: null,
  og_title: null,
  og_description: null,
  twitter_image: null,
  twitter_title: null,
  twitter_description: null,
  custom_template: null,
  primary_author: p.authors[0],
  primary_tag: p.tags[0] ?? null,
  ...p,
  url: `${SITE}/${p.slug}/`
});
const LONG = [
  '<p>Every spring the Hearth Journal asks readers for the kitchens they cook in, and this year more than two hundred of you wrote in. We read every letter. What follows is a walk through the ones that stayed with us: the narrow galley in a converted chapel, the farmhouse range that has outlived three owners, and the student flat with one ring and a great deal of ambition.</p>',
  '<h2>The chapel galley</h2>',
  '<p>Margo Ellis cooks in what was once the vestry of a Methodist chapel. The room is two metres wide and five long, and the only window is a lancet arch set high in the wall. <a href="../chapel-conversion/">Her renovation diary</a> ran in issue 9; this time she shows us how the room works on a weeknight.</p>',
  '<figure class="kg-card kg-image-card"><img src="/content/images/2026/08/dining.jpg" alt="A long table set for eight"><figcaption>The table came from the chapel hall.</figcaption></figure>',
  '<h2>Three owners, one range</h2>',
  '<p>The cast-iron range in the Okafor family farmhouse was fitted in 1958. It has been relined twice and converted from solid fuel to oil, and it still heats the house. Tomasz Okafor explains what he would keep and what he would change if he started again.</p>',
  '<ul><li>Keep the warming oven: it proves bread overnight.</li><li>Change the flue: it was never meant for oil.</li><li>Keep the rail: it dries everything.</li></ul>',
  '<h2>One ring, no excuses</h2>',
  '<p>Finally, a letter from Priya, who cooks for five housemates on a single induction ring and a toaster oven. Her rota, her shopping list and her one-pan dal are reprinted in full, with her permission.</p>',
  '<blockquote>Nobody needs a big kitchen. They need a sharp knife and a plan.</blockquote>'
].join('');
const POSTS = [
  post(0, {
    title: 'About the editors',
    slug: 'about-the-editors',
    html: '<p>This is an independent magazine about places and people. <a href="../write-for-us/">Send a story.</a></p>',
    custom_excerpt: 'In issue 1 the editors visit an unexpected corner of town.',
    excerpt: 'This is an independent magazine about places and people.',
    feature_image: `${SITE}/content/images/2026/08/kitchen.jpg`,
    feature_image_alt: 'Blue cabinets under a window',
    published_at: '2026-11-20T09:00:00.000Z',
    updated_at: '2026-11-20T09:30:00.000Z',
    meta_title: 'Hearth guide to About the editors',
    meta_description: 'A practical tour from the editors, with visits and workshop tips for stop 1.',
    canonical_url: `${SITE}/about-the-editors/`,
    authors: [person('Kamal Bose', 'kamal')],
    tags: [tag('Editorial')]
  }),
  post(1, {
    title: 'Kitchens our readers cook in',
    slug: 'kitchens-our-readers-cook-in',
    html: LONG,
    custom_excerpt: null,
    excerpt:
      'Every spring the Hearth Journal asks readers for the kitchens they cook in, and this year more than two hundred of you wrote in.',
    feature_image: `${SITE}/content/images/2026/08/reading.jpg`,
    // The image description the review exercise looks for: none was written.
    feature_image_alt: null,
    published_at: '2026-11-19T10:45:00.000Z',
    updated_at: '2026-12-02T16:10:00.000Z',
    meta_title: 'Kitchens our readers cook in, from a chapel to a farmhouse',
    meta_description: 'Two hundred letters, three kitchens: a chapel galley, a 1958 range and a single induction ring.',
    canonical_url: `${SITE}/kitchens-our-readers-cook-in/`,
    authors: [person('Chloé Rive', 'chloe'), person('Tomasz Okafor', 'tomasz')],
    tags: [tag('Homes'), tag('Readers')],
    reading_time: 4
  }),
  post(2, {
    title: 'Winter market notes',
    slug: 'winter-market-notes',
    html: '<p>The market moves indoors in December. Stalls open at eight.</p>',
    custom_excerpt: null,
    excerpt: 'The market moves indoors in December.',
    feature_image: `${SITE}/content/images/2026/08/studio.jpg`,
    feature_image_alt: 'Crates of apples under a striped awning',
    published_at: '2026-11-12T08:00:00.000Z',
    updated_at: '2026-11-12T08:00:00.000Z',
    // No canonical address and no search description: the review exercise asks why.
    meta_title: null,
    meta_description: null,
    canonical_url: null,
    authors: [person('Kamal Bose', 'kamal')],
    tags: []
  }),
  post(3, {
    title: 'Write for us',
    slug: 'write-for-us',
    html: '<p>Review <a href="../our-standards/">our standards</a> before sending your story.</p>',
    custom_excerpt: 'Words from the Hearth Journal, story 2.',
    excerpt: 'Review our standards before sending your story.',
    feature_image: null,
    feature_image_alt: null,
    published_at: '2026-11-02T10:45:00.000Z',
    updated_at: '2026-11-02T10:45:00.000Z',
    meta_title: null,
    meta_description: null,
    canonical_url: null,
    authors: [person('Chloé Rive', 'chloe')],
    tags: [tag('Editorial')]
  }),
  post(4, {
    title: 'Our standards',
    slug: 'our-standards',
    html: '<p>How we check facts, credit photographers and correct mistakes.</p>',
    custom_excerpt: null,
    excerpt: 'How we check facts, credit photographers and correct mistakes.',
    feature_image: null,
    feature_image_alt: null,
    published_at: '2026-10-28T10:45:00.000Z',
    updated_at: '2026-10-28T10:45:00.000Z',
    meta_title: null,
    meta_description: null,
    canonical_url: null,
    authors: [person('Kamal Bose', 'kamal')],
    tags: []
  })
];

const { WORK, cleanup } = scratch('design-source-record-compare');
const { app, win, errors } = await launch(WORK, {}, { viewport: LAPTOP });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const metrics = [];

await createProject(win, { name: 'Hearth Pages', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
const r = await win.evaluate(() =>
  window.builder.project.apply({ operations: [{ type: 'collection.create', collectionId: 'posts' }] }, { label: 'Posts for the capture' })
);
if (!r?.ok) throw new Error(`posts: ${JSON.stringify(r?.error ?? r)}`);

const dialog = () => win.locator('.modal').last();
const sample = () => dialog().locator('[data-testid="source-sample"]');
/** Record `n`'s fold (counted from 1), by the record it holds. */
const record = (n) =>
  sample()
    .locator('details')
    .filter({ has: win.locator(`[data-record="${n - 1}"]`) })
    .first();
const head = (n) => record(n).locator(':scope > summary');
/** Record `n`'s row for a detail, by the detail's name. */
const row = (n, label) =>
  record(n)
    .locator('tr')
    .filter({ has: win.locator('th', { hasText: new RegExp(`^${label}$`) }) })
    .first();
/** Opens record `n`'s every detail, where its rows are. */
async function details(n) {
  const fold = record(n).locator('details.sd-fields').first();
  if (!(await fold.evaluate((d) => d.open))) await fold.locator(':scope > summary').click();
  await pause(200);
}
/** Puts `loc` at the top of the dialog's scrolling body, `offset` px down, or centred. */
async function place(loc, where = 'start', offset = 0) {
  await loc.evaluate(
    (el, [where, offset]) => {
      el.scrollIntoView({ block: where });
      if (offset) el.closest('.modal-body')?.scrollBy(0, -offset);
    },
    [where, offset]
  );
  await pause(150);
}

/** The whole window in each theme; `check` must be visible in the dialog at the moment of capture. */
async function shot(state, check, { themes = ['light', 'dark'], size = 'laptop', blur = true } = {}) {
  if (blur) await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    if (blur) await win.mouse.move(2, 2);
    await pause(300);
    const visible = await check()
      .isVisible()
      .catch(() => false);
    const inView =
      visible &&
      (await check().evaluate((el) => {
        const b = el.getBoundingClientRect();
        return b.bottom > 0 && b.top < window.innerHeight;
      }));
    if (!inView) {
      await win.screenshot({ path: join(OUT, `FAILED-${state}.png`) });
      throw new Error(`"${state}" (${theme}, ${size}): its marker is not on screen; refusing to write`);
    }
    const path = join(OUT, `${state}--${size}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
/** How tall the open records stand, against the dialog's scrolling body: the issue measured 1,452 px for two. */
async function measure(label) {
  const m = await sample().evaluate((el) => {
    const open = [...el.querySelectorAll('details[open]')].filter((d) => d.querySelector(':scope > [data-record]'));
    const box = el.closest('.modal-body');
    return {
      open: open.length,
      records: Math.round(open.reduce((s, d) => s + d.getBoundingClientRect().height, 0)),
      view: box?.clientHeight ?? 0
    };
  });
  metrics.push(`${label}: ${m.open} open records take ${m.records}px; the dialog body shows ${m.view}px`);
  console.log('METRIC', metrics.at(-1));
}

// ---- Connect Posts to Ghost ----
await win.locator('.rail [aria-label="Content"]').click();
await win
  .locator('[data-testid="collection-options-posts"], .posts-switch')
  .first()
  .waitFor({ timeout: 15000 })
  .catch(async (e) => {
    await win.screenshot({ path: join(OUT, 'FAILED-panel.png') });
    throw e;
  });
if (!(await win.locator('[data-testid="collection-options-posts"]').count())) {
  await win.locator('.posts-switch').click();
  await win
    .getByRole('menuitemradio', { name: /^Posts/ })
    .or(win.getByRole('menuitem', { name: /^Posts/ }))
    .first()
    .click();
}
await win.locator('[data-testid="collection-options-posts"]').click();
await win.getByRole('menuitem', { name: /Connect external source/ }).click();
await dialog().waitFor();
await pause(300);
await dialog().getByLabel('Kind of source', { exact: true }).selectOption('ghost');
await pause(200);
await dialog().getByLabel('Name', { exact: true }).fill('Hearth Journal');
await dialog().getByLabel('API URL', { exact: true }).fill(SITE);
await dialog()
  .getByLabel(/Content API key’s name/)
  .fill('ghost-key');
await pause(200);
await dialog().getByLabel('Value of the secret ghost-key').fill('5f1c0a9e2b7d4c3e8a6b1d2f9e');
await dialog().getByRole('button', { name: 'Keep on this computer' }).click();
await pause(400);
// The search settings Ghost sends, read too, as an author checking an import would.
for (const [label, path] of [
  ['Search title', 'meta_title'],
  ['Search description', 'meta_description'],
  ['Canonical address', 'canonical_url']
]) {
  await dialog().getByLabel(label, { exact: true }).first().fill(path);
}
await pause(200);
const runTest = async () => {
  await win.locator('[data-testid="source-test"]').click();
  await sample()
    .first()
    .waitFor({ timeout: 30000 })
    .catch(async (e) => {
      await win.screenshot({ path: join(OUT, 'FAILED-test.png') });
      throw new Error(
        `the Test gave no sample: ${await dialog()
          .locator('[data-testid="source-status"]')
          .innerText()
          .catch(() => '?')}`,
        {
          cause: e
        }
      );
    });
  await pause(600);
};
await runTest();

// ---- The sample as it lands: record 1 open ----
await place(sample());
await measure('laptop, first record open');
await shot('sample', () => head(1));

// ---- Two records open, the second's head at the top ----
if (!(await record(2).evaluate((d) => d.open))) await head(2).click();
await pause(300);
await measure('laptop, two records open');
await place(record(2), 'start');
await shot('second', () => head(2));

// ---- The second story's image description: found, then where it is read ----
const alt = () => row(2, 'Featured image alt text');
const altSeen = () => record(2).locator('figcaption').first();
await place(altSeen(), 'center');
await shot('second-alt', altSeen, { themes: ['light'] });
const jump = record(2)
  .getByRole('button', { name: /change where Featured image alt text is read from/ })
  .first();
await jump.click();
await pause(500);
const altInput = () => dialog().getByLabel('Featured image alt text', { exact: true }).first();
await shot('jumped', altInput, { themes: ['light'], blur: false });
await altInput().fill('title');
await pause(300);
await shot('jumped-changed', altInput, { themes: ['light'], blur: false });
// Back to the record it came from: the dialog's own way back when it has one, else the footer's link to the sample.
const back = dialog().getByRole('button', { name: /^Back to record 2/i });
if (await back.count()) await back.first().click();
else
  await dialog()
    .getByRole('button', { name: /^Show the (last )?sample$/ })
    .click();
await pause(500);
// Wherever the way back lands is what is captured: the record's own row, ideally, else the sample.
await shot('came-back', () => sample(), { themes: ['light'], blur: false });
await runTest();
// The pass goes back to the row the path was followed from, or, when the change cost other entries a value, to what
// it did to them: captured where it lands, then the change across records in both themes.
await pause(500);
const changes = () => sample().locator('.sd-changes').first();
const landed = (await changes().count()) ? changes : alt;
await shot('retested-alt', landed, { themes: ['light'], blur: false });
if (await changes().count()) {
  await place(changes(), 'start', 12);
  await shot('changes', changes);
  // From the change to the entry it was made for: its row, marked where the way lands.
  const entry = changes().getByRole('button', { name: /^Kitchens our readers cook in: show its/ });
  if (await entry.count()) {
    await entry.first().click();
    await pause(500);
    await shot('from-changes', alt, { themes: ['light'], blur: false });
  }
}

// ---- Why the third story has no canonical address ----
if (!(await record(3).evaluate((d) => d.open))) await head(3).click();
await pause(300);
await details(3);
const canonical = () => row(3, 'Canonical address');
await place(canonical(), 'center');
await shot('third-canonical', canonical);

// ---- Every record closed: the heads alone, as a list of the sample's stories ----
for (const n of [1, 2, 3]) if (await record(n).evaluate((d) => d.open)) await head(n).click();
await pause(300);
await place(sample());
await shot('heads', () => head(3), { themes: ['light'] });
for (const n of [1, 2]) await head(n).click();
await pause(300);

// ---- A larger display ----
await win.setViewportSize(DISPLAY);
await pause(600);
await place(sample());
await measure('display, three records open');
await shot('sample', () => head(1), { size: 'display' });
await place(record(2), 'start');
await shot('second', () => head(2), { size: 'display' });

await win.keyboard.press('Escape');
await pause(300);
if (await win.locator('.modal').count()) await win.locator('.modal .modal-head [aria-label="Close"]').last().click();
await pause(300);
// A dialog closed on unsaved settings may ask whether to keep them.
const discard = win.getByRole('button', { name: /Discard|Close without saving|Don’t keep/i });
if (await discard.count()) await discard.first().click();
const st = (await win.evaluate(() => window.builder.project.snapshot())).state;
if (Object.keys(st.sources ?? {}).length) throw new Error('the capture saved a source; it must only test');
if (errors.length) throw new Error(`page errors: ${errors.join('\n')}`);
await win.evaluate(() => window.builder.projects.close());
await app.close();
server.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('FAILED')).length;
for (const m of metrics) console.log('METRIC', m);
console.log(`source record compare capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
