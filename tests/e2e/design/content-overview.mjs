// Design capture for the Content overview (#5910): a collection open with no entry open, where the sidebar and the main
// list share the screen, and the moves around it (into a story, back, the Table view, a working set narrowed by status,
// category and words, several stories picked). A Journal of three stories first, then a busy one of sixteen with long
// titles, photos, drafts, a scheduled story, categories, tags and authors. Laptop (1280×800) and wide (1600×960), light
// and dark. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/content-overview.mjs
//
// Drives the real (built) app and writes `{state}--{size}--{theme}.png`, each the whole window. Every capture checks its
// state on screen after it settles and throws rather than writing a wrong image.
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MOD, createProject, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('content overview capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT) throw new Error('DESIGN_CAPTURE_DIR must name a folder outside the repository');
mkdirSync(OUT, { recursive: true });
const SIZES = { laptop: { width: 1280, height: 800 }, wide: { width: 1600, height: 960 } };
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const { WORK, cleanup } = scratch('content-overview');
const { app, win, errors } = await launch(WORK, {}, { viewport: SIZES.laptop });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function setSize(size) {
  await win.setViewportSize(SIZES[size]);
  await pause(400);
}

/** Capture a state at a size in the given themes; `check` must be visible, and `verify` hold, at the moment of capture. */
async function shot(state, check, { size = 'laptop', themes = LIGHT, verify = null, keepPointer = false } = {}) {
  await setSize(size);
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    if (!keepPointer) await win.mouse.move(SIZES[size].width - 60, SIZES[size].height - 60);
    await pause(350);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${size}, ${theme}) did not render "${check}"; refusing to write`);
    if (verify) {
      const why = await verify();
      if (why) throw new Error(`state "${state}" (${size}, ${theme}): ${why}; refusing to write`);
    }
    const path = join(OUT, `${state}--${size}--${theme}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

const apply = async (operations, label) => {
  const r = await win.evaluate(({ operations, label }) => window.builder.project.apply({ operations }, { label }), { operations, label });
  if (!r?.ok) throw new Error(`${label}: ${JSON.stringify(r?.error ?? r)}`);
  await pause(600);
  return r;
};
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());

// The main list (EntryList) and the sidebar (PostsPanel).
const main = win.locator('.entry-list');
const side = win.locator('.posts-panel');
const mainRow = (title) => main.locator('[data-entry]', { hasText: title }).first();
const visible = (l) =>
  l
    .first()
    .isVisible()
    .catch(() => false);

/** The overview's find: the main list's where it has one, else the sidebar's. */
async function findWords(text) {
  const inMain = main.locator('.entry-list-find input');
  const input = (await visible(inMain)) ? inMain : side.locator('.posts-find input');
  await input.first().fill(text);
  await pause(500);
}
/** A status scope (Drafts, Ready, All): the sidebar's where it offers one, else the main list's. */
async function chooseStatus(label) {
  const inSide = side.getByRole('radio', { name: new RegExp(`^${label}\\b`) });
  const inSideNav = side.locator(`[data-scope-status]`, { hasText: label });
  if (await visible(inSideNav)) await inSideNav.first().click();
  else if (await visible(inSide)) await inSide.first().click();
  else
    await main
      .getByRole('radio', { name: new RegExp(`^${label}\\b`) })
      .first()
      .click();
  await pause(500);
}
/** A category or tag scope, by its name: the sidebar's term list where there is one, else its category menu. */
async function chooseTerm(label) {
  const nav = side.locator('[data-scope-term]', { hasText: label });
  const inMain = main.locator('[data-scope-term]', { hasText: label });
  if (await visible(nav)) await nav.first().click();
  else if (await visible(inMain)) await inMain.first().click();
  else {
    // One menu for each grouping: the one that has the term.
    let chosen = false;
    for (const select of await win.locator('.posts-category, .entry-list-category').all()) {
      const value = await select.evaluate((el, l) => [...el.options].find((o) => o.textContent.trim().startsWith(l))?.value, label);
      if (!value) continue;
      await select.selectOption(value);
      chosen = true;
      break;
    }
    if (!chosen) throw new Error(`no category or tag named ${label}`);
  }
  await pause(500);
}
/** Clear every narrowing the overview shows (status, category, words). */
async function clearScope() {
  for (const input of await win.locator('.entry-list-find input, .posts-find input').all())
    if (await input.isVisible().catch(() => false)) await input.fill('');
  // The sidebar's Any rows where it shows its scopes; else every removable token in the main list.
  for (const any of [side.locator('[data-scope-status="all"]'), side.locator('[data-scope-term=""]')])
    if (await visible(any)) for (const row of await any.all()) await row.click();
  for (let i = 0; i < 3 && (await visible(main.locator('.entry-list-token'))); i++) await main.locator('.entry-list-token').first().click();
  for (const select of await win.locator('.posts-category, .entry-list-category').all())
    if (await visible(select)) await select.selectOption('');
  await pause(400);
}
/** The titles the main list shows now, in order. */
const mainTitles = () => main.locator('[data-entry] .entry-list-title').allInnerTexts();

// ---- A project whose Journal has three stories ----
await createProject(win, { name: 'Fieldwork Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
await pause(1200);
const assets = Object.values((await snapshot()).state.assets.assets).filter((a) => a.kind === 'image' && a.file);
const rooms = assets.filter((a) => !/portrait/i.test(a.name ?? '')).map((a) => a.id);
const portraits = assets.filter((a) => /portrait/i.test(a.name ?? '')).map((a) => a.id);
if (rooms.length < 4 || portraits.length < 2)
  throw new Error(`the starter's sample pictures: ${rooms.length} rooms, ${portraits.length} portraits`);

if (!(await snapshot()).state.collections.posts)
  await apply([{ type: 'collection.create', collectionId: 'posts', route: '/journal/' }], 'Start the Journal');
await apply([{ type: 'collection.update', collectionId: 'posts', name: 'Journal' }], 'Name it Journal').catch((e) =>
  console.log('rename skipped:', e.message)
);
await apply(
  [
    ...['Small spaces', 'Planning', 'Colour'].map((label) => ({
      type: 'collection.createTerm',
      collectionId: 'posts',
      taxonomyId: 'categories',
      label
    })),
    ...['Kitchens', 'Lighting', 'Materials'].map((label) => ({
      type: 'collection.createTerm',
      collectionId: 'posts',
      taxonomyId: 'tags',
      label
    }))
  ],
  'Categories and tags'
);
// [title, excerpt, date, draft, author, category, tags, picture]
const STARTER = [
  [
    'Rethinking the kitchen table in a narrow terrace',
    'Why a folding leaf earns its place in a busy kitchen.',
    '2026-11-27',
    true,
    'Tess Rhodes',
    'small-spaces',
    ['kitchens'],
    'room'
  ],
  [
    'Lighting a reading nook without losing the view',
    'Three lamps at different heights keep the room in use after sunset.',
    '2026-11-26',
    false,
    'Hannah Wells',
    'colour',
    ['lighting'],
    'room'
  ],
  [
    'On site with Anika Morrell',
    'The person behind the drawings for this season’s homes.',
    '2026-11-25',
    true,
    'Lena May',
    'planning',
    [],
    'portrait'
  ]
];
const BUSY = [
  [
    'The light in a north-facing bedroom',
    'How we chose warm linen for the curtains and bed.',
    '2026-11-24',
    false,
    'Lena May',
    'colour',
    ['lighting'],
    'room'
  ],
  [
    'How to keep the original kitchen fittings',
    'Oak drawer runners and brass handles were the only parts we replaced.',
    '2026-11-23',
    false,
    'Hannah Wells',
    'planning',
    ['kitchens'],
    'room'
  ],
  [
    'From the studio, December',
    'A month of material tests, small kitchens and winter sun.',
    '2026-11-22',
    true,
    'Lena May',
    'colour',
    ['lighting'],
    'portrait'
  ],
  [
    'Our shortlist of paints for woodwork',
    'Seven colours that make the grain the main event.',
    '2026-11-21',
    false,
    'Tess Rhodes',
    'colour',
    ['materials'],
    'room'
  ],
  [
    'What a proper survey should include',
    'Our measured drawings show exactly where the daylight falls.',
    '2026-11-20',
    true,
    'Hannah Wells',
    'planning',
    [],
    'portrait'
  ],
  [
    'The hidden storage in a kitchen for a family of five',
    'Four ways to keep the worktop clear and the tools close to hand.',
    '2026-11-19',
    false,
    'Lena May',
    'colour',
    ['kitchens'],
    'room'
  ],
  [
    'Keeping the original floorboards',
    'Sanding, filling and oiling a hundred-year-old floor without replacing a single board.',
    '2026-11-18',
    true,
    'Tess Rhodes',
    'small-spaces',
    ['materials'],
    null
  ],
  [
    'A guide to choosing sustainable timber finishes for floors, decks, joinery and the kitchen cabinets you will touch every day',
    'Oils, waxes and water-based lacquers compared over a year of wear in three of our own homes.',
    '2026-11-12',
    false,
    'Hannah Wells',
    'planning',
    ['materials', 'kitchens'],
    'room'
  ],
  [
    'Tiles for a bathroom with no window',
    'Glossy, pale and large-format: what bounced the light and what didn’t.',
    '2026-11-05',
    false,
    'Lena May',
    'small-spaces',
    ['lighting'],
    'room'
  ],
  ['Studio holiday hours', 'We close from 20 December and reopen on 6 January.', '2026-10-30', false, 'Tess Rhodes', 'planning', [], null],
  [
    'Three questions to ask before you plan a kitchen',
    'Before choosing a single cabinet, settle how you cook, who else is in the room and where the light falls across the day.',
    '2026-10-14',
    false,
    'Hannah Wells',
    'planning',
    ['kitchens', 'lighting'],
    'room'
  ],
  [
    'A winter colour forecast for living rooms',
    'Deep greens and clay reds, and how to use them in small doses.',
    '2026-12-20',
    false,
    'Lena May',
    'colour',
    [],
    'room',
    'scheduled'
  ],
  [
    'Before and after: a galley kitchen in Brunswick',
    'Moving the sink to the window gave the whole room back.',
    '2026-09-28',
    false,
    'Tess Rhodes',
    'small-spaces',
    ['kitchens'],
    'room'
  ]
];
let roomAt = 0;
let portraitAt = 0;
const entryOps = (list, from) =>
  list.map(([title, excerpt, date, draft, author, category, tags, picture, scheduled], i) => ({
    type: 'entry.create',
    collectionId: 'posts',
    entryId: `en_story${String(from + i).padStart(2, '0')}`,
    title,
    excerpt,
    publishedAt: date,
    draft,
    ...(scheduled ? { publishAt: `${date}T09:00:00.000Z` } : {}),
    authors: [{ credit: author }],
    terms: { categories: [category], tags },
    ...(picture === 'room'
      ? { featuredImage: rooms[roomAt++ % rooms.length] }
      : picture === 'portrait'
        ? { featuredImage: portraits[portraitAt++ % portraits.length] }
        : {}),
    body: [excerpt]
  }));
await apply(entryOps(STARTER, 0), 'Three stories');

await win.locator('.rail [aria-label="Content"]').click();
await pause(600);
// The Journal's own list (the sidebar may open at the collections level).
const journalAt = side.locator('[data-collection]', { hasText: 'Journal' }).first();
if (await visible(journalAt)) await journalAt.click();
await main.locator('[data-entry]').first().waitFor({ timeout: 20000 });
await pause(800);
const three = async () => ((await mainTitles()).length === 3 ? null : `the main list shows ${(await mainTitles()).length} stories, not 3`);
await shot('starter-overview', '.entry-list [data-entry]', { themes: BOTH, verify: three });
await shot('starter-overview', '.entry-list [data-entry]', { size: 'wide', verify: three });

// ---- The busy Journal ----
const scheduledRow = BUSY.findIndex((b) => b[8] === 'scheduled');
const plain = BUSY.filter((_, i) => i !== scheduledRow);
await apply(entryOps(plain, 3), 'Thirteen more stories');
await apply(entryOps([BUSY[scheduledRow]], 3 + plain.length), 'A scheduled story').catch(async (e) => {
  console.log('scheduled story as a draft instead:', e.message);
  const [t, x, d, , a, c, g, p] = BUSY[scheduledRow];
  await apply(entryOps([[t, x, d, true, a, c, g, p]], 3 + plain.length), 'A later story');
});
const total = Object.keys((await snapshot()).state.collections.posts.entries).length;
if (total !== 16) throw new Error(`the busy Journal has ${total} stories, not 16`);
await pause(800);
const sixteen = async () => {
  const n = await main.locator('[data-entry]').count();
  return n >= 8 ? null : `the main list draws only ${n} rows`;
};
await shot('busy-overview', '.entry-list [data-entry]', { themes: BOTH, verify: sixteen });
await shot('busy-overview', '.entry-list [data-entry]', { size: 'wide', themes: BOTH, verify: sixteen });

// The issue's working set: Drafts and "kitchen".
await chooseStatus('Drafts');
await findWords('kitchen');
await shot('busy-drafts-kitchen', '.entry-list [data-entry]', {
  themes: BOTH,
  verify: async () => {
    // Exactly the two drafts with "kitchen" in their words: the issue's two-in-common, now the only answer on screen.
    const t = (await mainTitles()).sort();
    const want = ['From the studio, December', 'Rethinking the kitchen table in a narrow terrace'];
    return JSON.stringify(t) === JSON.stringify(want) ? null : `the main list shows ${JSON.stringify(t)}, not the two kitchen drafts`;
  }
});
await clearScope();

// A category chosen.
await chooseTerm('Planning');
await shot('busy-category', '.entry-list [data-entry]', {
  verify: async () => {
    // Exactly the six stories filed under Planning, by their IDs.
    const ids = (await main.locator('[data-entry]').evaluateAll((rows) => rows.map((r) => r.dataset.entry))).sort();
    const want = ['en_story02', 'en_story04', 'en_story07', 'en_story10', 'en_story12', 'en_story13'];
    return JSON.stringify(ids) === JSON.stringify(want) ? null : `Planning shows ${JSON.stringify(ids)} in the main list`;
  }
});
await clearScope();

// Several stories picked for a group action: in the list that picks (the main list where it does, else the sidebar).
{
  const mainPicks = await main.locator('[role="listbox"][aria-multiselectable="true"]').count();
  const rows = mainPicks ? main.locator('[data-entry]') : side.locator('[data-post]');
  await rows.nth(1).click({ modifiers: [MOD], position: { x: 60, y: 12 } });
  await rows.nth(3).click({ modifiers: [MOD], position: { x: 60, y: 12 } });
  await rows.nth(4).click({ modifiers: [MOD], position: { x: 60, y: 12 } });
  await pause(500);
  await shot('busy-picked', '.posts-panel [data-post][aria-selected="true"], .entry-list [data-entry][aria-selected="true"]', {
    verify: async () => {
      const where = mainPicks ? '.entry-list [data-entry][aria-selected="true"]' : '.posts-panel [data-post][aria-selected="true"]';
      const n = await win.locator(where).count();
      return n === 3 ? null : `${n} stories picked, not 3`;
    }
  });
  await win.keyboard.press('Escape');
  await pause(300);
  // Picks that survive Escape are let go of by a plain click on empty space.
  if (await win.locator('[role="listbox"] [aria-selected="true"]').count()) {
    await win.keyboard.press('Escape');
    await pause(300);
  }
}

// Into a story from the main list, and back.
await clearScope();
await setSize('laptop');
await mainRow('How to keep the original kitchen fittings').click({ position: { x: 200, y: 12 } });
await win.locator('.post-bar').waitFor({ timeout: 20000 });
await pause(1200);
await shot('busy-open', '.post-bar', { themes: BOTH });
const crumb = win.locator('.post-bar .post-crumbs button', { hasText: 'Journal' });
await crumb.click();
await main.locator('[data-entry]').first().waitFor({ timeout: 15000 });
await pause(800);
await shot('busy-back', '.entry-list [data-entry]', {
  verify: async () => {
    // Focus on the very row of the story come back from, not merely an element with its words.
    const at = await win.evaluate(() =>
      document.activeElement?.closest('.entry-list [data-entry]') === document.activeElement ? document.activeElement.dataset.entry : null
    );
    return at === 'en_story04' ? null : `focus came back to ${at ?? 'no row'}, not the story`;
  }
});

// A deeper round trip: Ready only, scrolled to the list's end, into one story, on to another from the writer's
// sidebar, and back by the crumb: the second story's row has focus, in view, with Ready still chosen.
await chooseStatus('Ready');
await win.evaluate(() => {
  const box = document.querySelector('.entry-list-scroll');
  if (box) box.scrollTop = box.scrollHeight;
});
await pause(600);
await mainRow('Tiles for a bathroom with no window').click({ position: { x: 200, y: 12 } });
await win.locator('.post-bar').waitFor({ timeout: 20000 });
await pause(1000);
await side
  .locator('[data-post="en_story12"]')
  .first()
  .click({ position: { x: 120, y: 10 } });
await pause(1200);
await win.locator('.post-bar .post-crumbs button', { hasText: 'Journal' }).click();
await main.locator('[data-entry]').first().waitFor({ timeout: 15000 });
await pause(800);
await shot('busy-back-deep', '.entry-list [data-entry]', {
  verify: async () =>
    win.evaluate(() => {
      const el = document.activeElement;
      const row = el?.closest('.entry-list [data-entry]');
      if (row !== el) return `focus came back to ${el?.tagName ?? 'nothing'}, not a row`;
      if (row.dataset.entry !== 'en_story12') return `focus came back to ${row.dataset.entry}, not the story moved on to`;
      const box = document.querySelector('.entry-list-scroll').getBoundingClientRect();
      const r = row.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) return 'the story come back to is out of view';
      if (![...document.querySelectorAll('.entry-list-token')].some((t) => /Ready/.test(t.textContent))) return 'Ready is no longer chosen';
      return null;
    })
});
await clearScope();

// The Table view, at the wide size.
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await main.getByRole('radio', { name: /^Table/ }).click();
await win.locator('.entry-table').first().waitFor({ timeout: 10000 });
await pause(600);
await shot('busy-table', '.entry-table', { size: 'wide', themes: BOTH });
await main.getByRole('radio', { name: /^List/ }).click();
await pause(500);

await app.close();
cleanup();
const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`content overview capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
