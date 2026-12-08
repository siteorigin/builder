// Collection entry list capture: drives the real (built) app to Content with a collection chosen and no entry open,
// where the main pane lists the collection's entries (panels/EntryList). A Team of people with photos (some drafts,
// some without a photo), the list found by a word, narrowed to drafts, a find that matches nothing, an empty
// collection, the blog's dated list, and the Team at a 1180x760 window. Checks that arrow keys move from the find into
// the rows and Enter opens the entry. Also: the focused row, a collection of 42 projects, one synced from an outside
// source (read-only) and one connected to a source that hasn't synced yet. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/collection-entry-list.mjs
//
// Each capture is verified after it settles; a state that did not render throws instead of writing a wrong image.
// Files are named `{state}--{theme}.png` and show the whole window.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('collection entry list capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'collection-entry-list');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-entry-list-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const SCALE = Number(process.env.DESIGN_CAPTURE_SCALE ?? 2);
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: SCALE, mobile: false });
async function setWindow(width, height) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => window.innerWidth === w && window.innerHeight === h, [width, height]);
}
await setWindow(1440, 900);
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function until(check, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await pause(150);
  }
}

const list = win.locator('.post-writer .entry-list');
const rows = list.locator('[role="option"]');
/** Whether the list holds `n` rows, as its rows say it (a long list draws only those near its view, #4303). */
const listed = async (n) => (await rows.count()) > 0 && (await rows.first().getAttribute('aria-setsize')) === String(n);
/** Capture the window in the given themes; `verify` must hold at the moment of capture, with every row picture loaded. */
async function shot(state, verify, themes = BOTH) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    await win.mouse.move(4, 4);
    if (!(await verify().catch(() => false))) throw new Error(`state "${state}" (${theme}) did not render; refusing to write`);
    const blank = () =>
      win.evaluate(
        () =>
          [...document.querySelectorAll('.entry-list img')].filter(
            (i) =>
              i.getAttribute('src') &&
              i.getClientRects().length &&
              i.getBoundingClientRect().top < innerHeight &&
              i.getBoundingClientRect().bottom > 0 &&
              (!i.complete || !i.naturalWidth)
          ).length
      );
    await until(async () => (await blank()) === 0, `the pictures of "${state}"`, 8000).catch(() => undefined);
    if (await blank()) throw new Error(`state "${state}" (${theme}) has pictures that did not load; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path });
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

// The Team, empty: the designed empty state with its first-entry action.
await until(() => list.locator('.entry-list-empty').isVisible(), 'the empty Team');
await shot(
  'team-empty',
  async () =>
    (await list.locator('.entry-list-empty').getByRole('button', { name: 'Add the first team member' }).isVisible()) &&
    (await list.locator('h2').innerText()) === 'Team'
);

const state = (await snapshot()).state;
const pictures = Object.values(state.assets.assets).filter((a) => a.kind === 'image');
if (pictures.length < 3) throw new Error(`the starter has too few sample pictures: ${pictures.length}`);
const people = [
  ['Ana Ruiz', 'Associate Director', 'Residential', false],
  ['Ben Okafor', 'Senior Architect', 'Civic', false],
  ['Cleo Tane', 'Studio Manager', 'Operations', true],
  ['Dev Patel', 'Interior Designer', 'Residential', false],
  ['Eli Whitford-Henderson', 'Landscape Architect and Planning Lead', 'Landscape', false],
  ['Farah Haddad', 'Graduate Architect', 'Civic', true],
  ['Gus Lindqvist', 'Model Maker', 'Workshop', false]
];
await apply(
  people.map(([title, role, department, draft], i) => ({
    type: 'entry.create',
    collectionId: 'team',
    entryId: `en_team${String(i).padStart(4, '0')}`,
    title,
    draft,
    publishedAt: '2026-11-18',
    // Two without a photo, so a row shows the glyph in the picture's place.
    values: { role, department, ...(i === 3 || i === 6 ? {} : { photo: { assetId: pictures[i % pictures.length].id, alt: title } }) }
  })),
  'Add the team'
);
await until(async () => (await rows.count()) === people.length, 'the Team rows');

// ---- 1440x900 ----
await shot(
  'team-list',
  async () =>
    (await rows.count()) === people.length && (await list.locator('.entry-list-count').innerText()) === '7 team members, including 2 drafts'
);

const find = list.getByRole('textbox', { name: /Find team members/ });
await find.fill('arch');
await shot('team-find', async () => (await rows.count()) === 3 && (await list.locator('mark').count()) > 0, LIGHT);
await find.fill('');
await list.getByRole('radio', { name: /Drafts/ }).click();
await shot('team-drafts', async () => (await rows.count()) === 2, LIGHT);
await find.fill('zebra');
await shot(
  'team-nomatch',
  async () =>
    (await list.locator('.entry-list-nomatch').isVisible()) &&
    (await list.locator('.entry-list-nomatch').getByRole('button', { name: 'Clear find' }).isVisible()),
  BOTH
);
// Nothing anywhere: Clear find keeps the Drafts filter.
await list.locator('.entry-list-nomatch').getByRole('button', { name: 'Clear find' }).click();
await until(async () => (await rows.count()) === 2 && (await find.inputValue()) === '', 'the find cleared, Drafts kept');
// A find with matches under another status: the way back shows them, keeping the find.
await find.fill('okafor');
await shot(
  'team-elsewhere',
  async () =>
    (await list.locator('.entry-list-nomatch').isVisible()) && (await list.getByRole('button', { name: 'Show all matches' }).isVisible()),
  LIGHT
);
await list.getByRole('button', { name: 'Show all matches' }).click();
await until(async () => (await rows.count()) === 1 && (await find.inputValue()) === 'okafor', 'All, the find kept');
await find.fill('');
await until(async () => (await rows.count()) === people.length, 'the filter cleared');

// Keyboard: the find is focusable, Down goes into the rows, Down again moves on, Enter opens the entry it is on.
await find.focus();
await win.keyboard.press('ArrowDown');
await win.keyboard.press('ArrowDown');
const focused = await win.evaluate(() => document.activeElement?.getAttribute('data-entry'));
if (focused !== 'en_team0001') throw new Error(`arrow keys reached ${focused}, not the second row`);
await shot('team-focus', () => win.evaluate(() => document.activeElement?.matches('[role="option"]:focus-visible') ?? false), BOTH);
// The list keeps one tab stop, where focus last was: Shift+Tab leaves the list rather than landing on its first row.
const stops = await rows.evaluateAll((els) => els.filter((el) => el.tabIndex === 0).map((el) => el.dataset.entry));
if (stops.join() !== 'en_team0001') throw new Error(`the list's tab stops are ${stops.join() || 'none'}, not the focused row`);
await win.keyboard.press('Shift+Tab');
if (await win.evaluate(() => !!document.activeElement?.closest('[role="option"]'))) throw new Error('Shift+Tab stayed in the list');
await rows.nth(1).focus();
await win.keyboard.press('Enter');
await until(() => win.locator('.post-crumb-entry').filter({ hasText: 'Ben Okafor' }).isVisible(), 'Ben Okafor opened from the keyboard');
// Focus goes on to the opened entry's title, never left on the page's body.
await until(
  () => win.evaluate(() => document.activeElement?.matches('.post-title-input') ?? false),
  'focus on the opened entry’s title',
  5000
);
// Back to the collection: the list again.
await win.locator('.post-crumbs button', { hasText: 'Team' }).click();
await until(async () => (await rows.count()) === people.length, 'the Team list again');

// ---- 1180x760 ----
await setWindow(1180, 760);
await pause(400);
await shot(
  'team-narrow',
  async () => (await rows.count()) === people.length && (await win.evaluate(() => document.documentElement.scrollWidth <= innerWidth)),
  BOTH
);
await setWindow(1440, 900);

// ---- The blog: a dated list, newest first, with excerpts ----
await apply(
  [
    { type: 'collection.create', collectionId: 'posts' },
    ...['Opening the new reading room', 'Notes from the library roof', 'What a retrofit costs', 'Winter hours'].map((title, i) => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_post${i}`,
      title,
      draft: i === 0,
      publishedAt: `2026-1${1 - Math.floor(i / 2)}-${String(20 - i * 4).padStart(2, '0')}`,
      excerpt: 'A short note from the studio about the work, the people and the places we build for.'
    }))
  ],
  'Start the blog'
);
await win.locator('.post-crumbs button', { hasText: 'Content' }).click();
await win.locator('.posts-panel [data-collection="posts"]').click();
await until(async () => (await list.locator('h2').innerText()) === 'Posts' && (await rows.count()) === 4, 'the Posts list');
await shot('posts-list', async () => (await list.locator('time').count()) === 4, BOTH);

/** Show another collection's list, from Content's collections. */
async function showCollection(id, name) {
  await win.locator('.post-crumbs button', { hasText: 'Content' }).click();
  await win.locator(`.posts-panel [data-collection="${id}"]`).click();
  await until(async () => (await list.locator('h2').innerText()) === name, `the ${name} list`);
}

// ---- Many entries: 42 projects, some drafts, most with a cover ----
const places = [
  'Harbour',
  'Kauri',
  'Northcote',
  'Riverside',
  'Te Atatū',
  'Ōtaki',
  'Mangere',
  'Point Chevalier',
  'Devonport',
  'Grey Lynn',
  'Ponsonby',
  'Avondale',
  'Onehunga',
  'Titirangi'
];
const kinds = ['Library', 'House', 'Community Hall', 'School Gymnasium', 'Townhouses', 'Boatshed Retrofit'];
const clients = ['Harbour District Council', 'Private client', 'Kāinga Ora', 'Ministry of Education', 'Waterfront Trust'];
await apply(
  [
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
        image: { type: 'image', label: 'Image', default: { assetId: null, alt: '' } }
      }
    },
    ...Array.from({ length: 42 }, (_, i) => ({
      type: 'entry.create',
      collectionId: 'projects',
      entryId: `en_proj${String(i).padStart(4, '0')}`,
      title: `${places[i % places.length]} ${kinds[i % kinds.length]}`,
      draft: i % 7 === 3,
      publishedAt: '2026-10-01',
      updatedAt: `2026-${String(11 - (i % 9)).padStart(2, '0')}-${String(1 + ((i * 5) % 27)).padStart(2, '0')}`,
      values: {
        client: clients[i % clients.length],
        completed: `20${String(18 + (i % 8))}-0${1 + (i % 9)}-15`,
        ...(i % 5 === 4 ? {} : { image: { assetId: pictures[i % pictures.length].id, alt: 'Project photo' } })
      }
    }))
  ],
  'Add projects'
);
await showCollection('projects', 'Projects');
await until(() => listed(42), 'the 42 project rows');
await shot(
  'many-list',
  async () => (await listed(42)) && (await list.locator('.entry-list-count').innerText()) === '42 projects, including 6 drafts',
  BOTH
);
// Scrolled into the middle: the find and filter stay in reach.
await win.evaluate(() => {
  const el = document.querySelector('.post-writer:not([hidden]) .entry-list-scroll');
  if (el) el.scrollTop = 1200;
});
await shot(
  'many-scrolled',
  async () =>
    (await win.evaluate(() => document.querySelector('.post-writer:not([hidden]) .entry-list-scroll')?.scrollTop ?? 0)) > 600 &&
    (await list.getByRole('textbox', { name: /Find projects/ }).isVisible()),
  LIGHT
);
await win.evaluate(() => {
  const el = document.querySelector('.post-writer:not([hidden]) .entry-list-scroll');
  if (el) el.scrollTop = 0;
});
await setWindow(1180, 760);
await pause(400);
await shot(
  'many-narrow',
  async () => (await listed(42)) && (await win.evaluate(() => document.documentElement.scrollWidth <= innerWidth)),
  LIGHT
);
await setWindow(1440, 900);

// ---- Synced from an outside source: read-only, no New ----
const feed = createServer((req, res) => {
  const people = ['Rangi Parata', 'Sofia Brennan', 'Tomás Ortega', 'Wen Li', 'Yusuf Demir'].map((headline, i) => ({
    uuid: `adv-${i}`,
    headline
  }));
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: people }));
});
await new Promise((r) => feed.listen(0, '127.0.0.1', r));
const feedUrl = `http://127.0.0.1:${feed.address().port}/v1/advisors`;
await apply(
  [
    {
      type: 'collection.create',
      collectionId: 'advisors',
      name: 'Advisors',
      singularName: 'Advisor',
      kind: 'structured',
      hasBody: false,
      pages: { detail: false, archive: false }
    }
  ],
  'Add advisors'
);
const opening = (await snapshot()).workspaceKey;
const saved = await win.evaluate(
  ({ url, opening }) =>
    window.builder.project.saveSource(
      {
        sourceId: 'advisors',
        name: 'Advisors feed',
        adapter: 'rest',
        collectionId: 'advisors',
        config: { url, itemsPath: 'data' },
        mapping: { externalId: 'uuid', title: 'headline' }
      },
      opening,
      null
    ),
  { url: feedUrl, opening }
);
if (!saved?.ok) throw new Error(`could not save the advisors source: ${JSON.stringify(saved)}`);
const synced = await win.evaluate((opening) => window.builder.project.syncSource('advisors', opening), opening);
if (!synced?.ok) throw new Error(`could not sync the advisors source: ${JSON.stringify(synced)}`);
await until(async () => Object.keys((await snapshot()).state.collections.advisors.entries).length === 5, 'the synced advisors');
await showCollection('advisors', 'Advisors');
await shot(
  'synced-list',
  async () => (await rows.count()) === 5 && (await list.getByRole('button', { name: /New advisor/ }).count()) === 0,
  BOTH
);

// ---- Connected to a source that hasn't synced yet: empty, entries come from there ----
await apply(
  [
    {
      type: 'collection.create',
      collectionId: 'events',
      name: 'Events',
      singularName: 'Event',
      kind: 'structured',
      hasBody: false,
      pages: { detail: false, archive: false }
    }
  ],
  'Add events'
);
const linked = await win.evaluate(
  ({ url, opening }) =>
    window.builder.project.saveSource(
      {
        sourceId: 'events',
        name: 'Events feed',
        adapter: 'rest',
        collectionId: 'events',
        config: { url, itemsPath: 'data' },
        mapping: { externalId: 'uuid', title: 'headline' }
      },
      opening,
      null
    ),
  { url: feedUrl.replace('advisors', 'events'), opening }
);
if (!linked?.ok) throw new Error(`could not save the events source: ${JSON.stringify(linked)}`);
await showCollection('events', 'Events');
await shot(
  'source-empty',
  async () =>
    (await list.locator('.entry-list-empty').isVisible()) && (await list.getByRole('button', { name: /New event/ }).count()) === 0,
  LIGHT
);
feed.close();

if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
await app.close();
rmSync(WORK, { recursive: true, force: true });
console.log(`wrote ${written.length} captures to ${OUT}`);
