// Record form capture harness: drives the real (built) app to the writer's form for a record (an entry of a collection
// with no text of its own, whose fields are the whole form), as the Content tab's Team members starter makes it: a new
// member with nothing filled in, one with every field filled (a photo, Featured on, an excerpt, a featured image), the
// same in a narrow writer, with keyboard focus in a field, and with Publishing open, plus a Testimonials record (a
// quote over several lines) and a Projects entry, whose form sits above its text. Writes one PNG of the writer per
// state and theme. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/entry-form.mjs
//
// Each capture is verified after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('record form capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'entry-form');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-entry-form-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 1000 });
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

const writer = win.locator('.post-writer');
/**
 * Capture the writer (its bar and the page, the whole of the page however tall) in the given themes; `verify` must hold
 * at the moment of capture. `pointer`: where the mouse rests, or null to leave it.
 */
async function shot(state, verify, themes = BOTH, { pointer = { x: 4, y: 4 } } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(250);
    if (pointer) await win.mouse.move(pointer.x, pointer.y);
    await pause(250);
    if (!(await verify().catch(() => false))) throw new Error(`state "${state}" (${theme}) did not render; refusing to write`);
    // Images in the page are decoded before the capture, so a thumbnail never shows as a blank box.
    const blankImages = () =>
      win.evaluate(
        () =>
          [...document.querySelectorAll('.post-page img')]
            .filter(
              (i) =>
                i.getAttribute('src') && i.getClientRects().length && (i.loading !== 'lazy' || i.getBoundingClientRect().top < innerHeight)
            )
            .filter((i) => !i.complete || !i.naturalWidth).length
      );
    await until(async () => (await blankImages()) === 0, `the images of "${state}"`, 8000).catch(() => undefined);
    const blank = await blankImages();
    if (blank) throw new Error(`state "${state}" (${theme}) has ${blank} image(s) that did not load; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await writer.screenshot({ path });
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

// ---- A business site with sample pictures, and the Team members starter made from the Content tab ----
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  join(WORK, 'sites')
);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1200);
await win.locator('.rail [aria-label="Content"]').click();
await win.locator('.post-writer [data-starter="team"]').click();
await until(async () => !!(await snapshot()).state.collections.team, 'the Team collection');
await pause(600);

const state = (await snapshot()).state;
const pictures = Object.values(state.assets.assets).filter((a) => a.kind === 'image' || /\.(jpe?g|png|webp)$/i.test(a.file ?? ''));
if (pictures.length < 3) throw new Error(`the starter has too few sample pictures: ${pictures.length}`);
const portrait = (
  Object.values(state.assets.assets).find((a) => /portrait|person|team|people/i.test(`${a.name ?? ''} ${a.file ?? ''}`)) ?? pictures[0]
).id;
const wide = pictures.find((p) => p.id !== portrait)?.id ?? pictures[1].id;

await apply([
  // As the person in the report made one: a name, and nothing else yet.
  { type: 'entry.create', collectionId: 'team', entryId: 'en_test0001', title: 'Test Guy', publishedAt: '2026-12-02' },
  {
    type: 'entry.create',
    collectionId: 'team',
    entryId: 'en_ana00001',
    title: 'Ana Ruiz',
    publishedAt: '2026-11-18',
    excerpt: 'Ana leads the studio’s residential work, from the first site visit to the last cushion, and has done for eleven years.',
    featuredImage: wide,
    values: {
      role: 'Associate Director',
      department: 'Residential',
      photo: { assetId: portrait, alt: 'Ana Ruiz, smiling, in the studio' },
      featured: true
    }
  }
]);
// Testimonials (a quote over several lines, a person and a company) and Projects (a form above its text), with the
// starters' own fields.
await apply([
  {
    type: 'collection.create',
    collectionId: 'testimonials',
    name: 'Testimonials',
    kind: 'structured',
    singularName: 'Testimonial',
    hasBody: false,
    pages: { detail: false, archive: false },
    fields: {
      quote: { type: 'string', label: 'Quote', multiline: true, default: '' },
      person: { type: 'string', label: 'Person', default: '' },
      company: { type: 'string', label: 'Company', default: '' },
      photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } }
    }
  },
  {
    type: 'collection.create',
    collectionId: 'projects',
    name: 'Projects',
    kind: 'structured',
    singularName: 'Project',
    hasBody: true,
    pages: { detail: true, archive: true },
    route: '/projects/',
    fields: {
      client: { type: 'string', label: 'Client', default: '' },
      completed: { type: 'date', label: 'Completed', default: '' },
      image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } },
      website: { type: 'link', label: 'Website', default: { type: 'none', target: '' } }
    },
    taxonomies: {
      categories: {
        label: 'Categories',
        terms: { civic: { label: 'Civic' }, housing: { label: 'Housing' }, retrofit: { label: 'Retrofit' } }
      }
    }
  }
]);
await apply([
  {
    type: 'entry.create',
    collectionId: 'testimonials',
    entryId: 'en_quote001',
    title: 'The Okafor family',
    publishedAt: '2026-10-04',
    values: {
      quote:
        'They listened to how we actually live, then drew a house around it. Two winters in, it is still the warmest, calmest place any of us has lived.',
      person: 'Chidi Okafor',
      company: 'Homeowner, Harbour Lane'
    }
  },
  {
    type: 'entry.create',
    collectionId: 'projects',
    entryId: 'en_proj0001',
    title: 'Harbour Lane library',
    publishedAt: '2026-09-14',
    excerpt: 'A Victorian corn exchange turned into a library with a reading room under the original roof.',
    featuredImage: wide,
    values: {
      client: 'Harbour District Council',
      completed: '2026-08-29',
      image: { assetId: wide, alt: 'The reading room under the restored roof trusses' },
      website: { type: 'url', target: 'https://harbourdistrict.example/library' }
    },
    body: ['The corn exchange had stood empty for twenty years when the council asked us to make it a library.']
  }
]);
await pause(500);

async function openCollection(id) {
  const back = win.locator('.posts-panel [aria-label="All collections"], .posts-panel .posts-back');
  if (
    await back
      .first()
      .isVisible()
      .catch(() => false)
  )
    await back.first().click();
  const pick = win.locator(`.content-collection-open[data-collection="${id}"]`);
  if (await pick.isVisible().catch(() => false)) await pick.click();
  else {
    await win.locator('.posts-switch').click();
    await win
      .locator('[role^="menuitem"]', { hasText: (await snapshot()).state.collections[id].settings.name })
      .first()
      .click();
  }
  await win.locator('.posts-panel .post-row').first().waitFor();
}
async function openEntry(collectionId, title) {
  await openCollection(collectionId);
  await win.locator('.posts-panel .post-row', { hasText: title }).first().click({ timeout: 8000 });
  await until(async () => (await win.locator('.post-title-input').inputValue()) === title, `the writer to show “${title}”`).catch(
    async (e) => {
      await win.screenshot({ path: join(OUT, '..', 'entry-form-debug.png') });
      throw e;
    }
  );
  await pause(600);
}
/** Tall enough that the whole page shows, so one capture is the whole form. */
async function fit() {
  const h = await win.locator('.post-page').evaluate((n) => n.getBoundingClientRect().height);
  await win.setViewportSize({ width: win.viewportSize().width, height: Math.max(1000, Math.ceil(h) + 220) });
  await pause(400);
}
const form = () => win.locator('[data-testid="entry-values"]').isVisible();

// ---- A new member: the form as it first shows ----
await openEntry('team', 'Test Guy');
await fit();
await shot('team-empty', form);
// The name emptied while typing: a note under it says leaving it empty puts the saved one back. Escape puts it back,
// and nothing is left marked or held.
const title = win.locator('.post-title-input');
await title.click();
await win.keyboard.press('Meta+A');
await win.keyboard.press('Backspace');
await pause(400);
await shot(
  'team-title-empty',
  async () => (await title.inputValue()) === '' && (await win.locator('.post-title-note').isVisible()),
  LIGHT,
  { pointer: null }
);
await win.keyboard.press('Escape');
await until(
  async () =>
    (await title.inputValue()) === 'Test Guy' &&
    !(await win.locator('.post-title-note').count()) &&
    !(await win.locator('.post-save-state.problem').count()),
  'Escape to put the saved name back, with nothing left marked'
);
await win.evaluate(() => document.activeElement?.blur());
// A refusal holds the writer a moment (it stops a Publish pressed as the field is left): wait it out, and dismiss its note.
await pause(2500);
for (const b of await win.locator('.toast-dismiss').all()) await b.click().catch(() => undefined);

// ---- Every field filled ----
await openEntry('team', 'Ana Ruiz');
await fit();
await shot('team-filled', async () => (await form()) && (await win.locator('.post-page img').count()) >= 2);

// Keyboard focus in Role: Tab into it from the title, as a keyboard user arrives.
await win.locator('.post-title-input').focus();
await win.keyboard.press('Tab');
await shot(
  'team-focus',
  () =>
    win.evaluate(() => !!document.activeElement?.closest('[data-entry-value="role"]') && document.activeElement.matches(':focus-visible')),
  LIGHT,
  { pointer: null }
);
await win.evaluate(() => document.activeElement?.blur());

// Publishing open.
const publishing = win.locator('.post-page .post-details .section-head').first();
await publishing.click();
await until(async () => (await publishing.getAttribute('aria-expanded')) === 'true', 'Publishing to open');
await fit();
await shot('team-publishing', async () => (await publishing.getAttribute('aria-expanded')) === 'true', LIGHT);
await publishing.click();
await pause(300);

// A narrow writer: a small window with the sidebar beside it.
await win.setViewportSize({ width: 900, height: 1000 });
await pause(500);
await fit();
await shot('team-narrow', form, LIGHT);
await win.setViewportSize({ width: 1440, height: 1000 });
await pause(400);

// ---- Other records ----
await openEntry('testimonials', 'The Okafor family');
await fit();
await shot('testimonial', form, LIGHT);
await openEntry('projects', 'Harbour Lane library');
await fit();
await shot('project', form, LIGHT);

if (errors.length) console.log('page errors:', errors.join('\n'));
await app.close();
rmSync(WORK, { recursive: true, force: true });
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(`wrote ${written.length} captures; ${files.length} PNGs in ${OUT}`);
if (written.length !== 10) throw new Error(`expected 10 captures, wrote ${written.length}`);
