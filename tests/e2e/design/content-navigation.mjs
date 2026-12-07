// Design capture for finding your way around Content: the sidebar at each of its levels (the project's collections,
// then one collection's entries) and the writer's bar, which says where the open entry sits and leads back up. A
// project with one collection (Team, one draft member), then one with a blog of fourteen posts beside Team and an
// empty Projects. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/content-navigation.mjs
//
// Drives the real (built) app at 2x and writes `{state}--{theme}.png`: `*-panel` states are cropped to the rail and
// sidebar, `*-window` states are the whole window. Every capture checks its state on screen after it settles and
// throws rather than writing a wrong image.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('content navigation capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'content-navigation');
mkdirSync(OUT, { recursive: true });
const SCALE = Number(process.env.DESIGN_CAPTURE_SCALE ?? 2);
const { WORK, cleanup } = scratch('content-navigation');
const { app, win } = await launch(WORK);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const cdp = await win.context().newCDPSession(win);
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 0, height: 0, deviceScaleFactor: SCALE, mobile: false });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const LIGHT = ['light'];
const BOTH = ['light', 'dark'];
const panel = win.locator('.posts-panel');
const row = (title) => panel.locator('[data-post]', { hasText: title }).first();
const openRow = (title) => row(title).click({ position: { x: 48, y: 12 } });

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** The rail and sidebar, plus a strip of the writer so the panel's edge reads; wider when a menu sticks out. */
async function panelClip() {
  const box = await win.locator('.side-panel').boundingBox();
  let right = box.x + box.width + 24;
  const menu = win.locator('.menu').first();
  if (await menu.isVisible().catch(() => false)) {
    const m = await menu.boundingBox();
    right = Math.max(right, (m?.x ?? 0) + (m?.width ?? 0) + 12);
  }
  return { x: 0, y: 0, width: Math.ceil(right), height: 620 };
}

async function shot(state, check, themes = LIGHT, { full = false, keepPointer = false, hover = null, wait = 200 } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (hover) await hover.hover();
    // Parked over the writer's blank margin, clear of every control and tooltip.
    else if (!keepPointer) await win.mouse.move(420, 840);
    await pause(wait);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(full ? {} : { clip: await panelClip() }) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}
const apply = async (operations, label) => {
  const r = await win.evaluate(({ operations, label }) => window.builder.project.apply({ operations }, { label }), { operations, label });
  if (!r?.ok) throw new Error(`${label}: ${JSON.stringify(r?.error)}`);
  await pause(700);
};

/** The project's collections: the sidebar's Content level where there is one, else the head's collection menu. */
async function toCollections() {
  const back = panel.locator('.posts-back');
  if (await back.isVisible().catch(() => false)) {
    await back.click();
    await panel.locator('[data-collection]').first().waitFor({ timeout: 5000 });
  } else {
    await panel.locator('.posts-switch').click();
    await win.locator('.menu').first().waitFor({ timeout: 5000 });
  }
  await pause(300);
}
/** One collection's entries, from the Content level or the collection menu. */
async function showCollection(name) {
  const at = panel.locator('[data-collection]', { hasText: name }).first();
  if (
    !(await at.isVisible().catch(() => false)) &&
    !(await win
      .locator('.menu')
      .first()
      .isVisible()
      .catch(() => false))
  )
    await toCollections();
  if (await at.isVisible().catch(() => false)) await at.click();
  else await win.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
  await pause(600);
}

// ---- One collection: Team, with one draft member (the plainest case) ----
await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
await pause(1000);
await apply(
  [
    { type: 'collection.create', collectionId: 'team', name: 'Team', singularName: 'Team member', kind: 'structured' },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_team01', title: 'Test Guy', draft: true }
  ],
  'Add Team'
);
await win.locator('.rail [aria-label="Content"]').click();
await panel.locator('[data-post]').first().waitFor({ timeout: 15000 });
await pause(500);
// Nothing open: the collection's list, and the writer's place with no entry in it.
await shot('team-none-window', '.posts-panel [data-post]', LIGHT, { full: true });
await openRow('Test Guy');
await win.locator('.post-bar').waitFor({ timeout: 20000 });
await pause(800);
await shot('team-open-window', '.post-bar', BOTH, { full: true });
await shot('team-open-panel', '.posts-panel [data-post]', LIGHT);

/** Where keyboard focus is, as a selector-ish description, for the level-change checks. */
const focused = () =>
  win.evaluate(() => {
    const a = document.activeElement;
    return a
      ? `${a.tagName.toLowerCase()}${a.dataset?.post ? `[data-post=${a.dataset.post}]` : ''}${a.dataset?.collection ? `[data-collection=${a.dataset.collection}]` : ''}${a.className ? `.${String(a.className).split(' ').join('.')}` : ''}`
      : 'none';
  });
// The writer's crumb back to the collection, where there is one: the entry closes and its row takes focus.
const crumb = win.locator('.post-bar .post-crumbs button', { hasText: 'Team' });
if (await crumb.isVisible().catch(() => false)) {
  await crumb.click();
  await win.locator('.post-body').waitFor({ state: 'detached', timeout: 10000 });
  await pause(500);
  const at = await focused();
  if (!at.includes('[data-post=en_team01]')) throw new Error(`the Team crumb left focus on ${at}, not Test Guy's row`);
  await shot('team-back-window', '.post-bar .post-crumbs', LIGHT, { full: true });
  // The owner's own view: Test Guy under the pointer, not open.
  await shot('team-hover-panel', '.posts-panel [data-post]', LIGHT, { hover: row('Test Guy') });
  // By keyboard: the sidebar's ‹ Content, Enter, then Enter on Team again; focus follows each level.
  await panel.locator('.posts-back').focus();
  await win.keyboard.press('Enter');
  await panel.locator('[data-collection]').first().waitFor({ timeout: 5000 });
  await pause(300);
  const up = await focused();
  if (!up.includes('[data-collection=team]')) throw new Error(`‹ Content left focus on ${up}, not Team's row`);
  await shot('index-window', '.posts-panel [data-collection]', LIGHT, { full: true, keepPointer: false });
  await win.keyboard.press('Enter');
  await panel.locator('[data-post]').first().waitFor({ timeout: 5000 });
  await pause(300);
  const down = await focused();
  if (!down.includes('[data-post=')) throw new Error(`opening Team left focus on ${down}, not its list`);
}

// ---- A blog of fourteen posts beside Team, and an empty Projects ----
const posts = [
  ['Choosing paint for a north-facing room', '2026-10-02', false, 'Mere Tane'],
  ['We’re opening a Wellington studio', '2026-11-18', true, 'Sam Okafor'],
  ['Kōwhai Street apartment: before and after', '2026-09-14', false, 'Mere Tane'],
  ['Five fabrics that survive a family', '2026-08-30', false, 'Ana Lima'],
  ['Lighting a hallway with no windows', '2026-08-03', false, 'Sam Okafor'],
  ['Notes from the Milan furniture fair', '2026-04-22', false, 'Ana Lima'],
  ['How we price a renovation', '2026-03-11', false, 'Mere Tane'],
  ['Draft: winter colour forecast', '2026-11-20', true, 'Ana Lima'],
  ['Harbourside café refit', '2026-02-07', false, 'Sam Okafor'],
  ['Small bathrooms, big tiles', '2026-01-19', false, 'Mere Tane'],
  ['A guide to sustainable timber finishes for floors, decks and joinery', '2025-12-02', false, 'Ana Lima'],
  ['Our year in projects', '2025-11-28', false, 'Sam Okafor'],
  ['Studio holiday hours', '2025-12-15', false, 'Mere Tane'],
  ['Choosing a kitchen benchtop', '2025-10-09', false, 'Ana Lima']
];
// The starter's sample pictures: rooms for posts (a few posts have none, as real blogs do), portraits for the team.
const assets = Object.values((await win.evaluate(() => window.builder.project.snapshot())).state.assets.assets).filter(
  (a) => a.kind === 'image' && a.file
);
const rooms = assets.filter((a) => !/portrait/i.test(a.name ?? '')).map((a) => a.id);
const portraits = assets.filter((a) => /portrait/i.test(a.name ?? '')).map((a) => a.id);
if (rooms.length < 4 || portraits.length < 2)
  throw new Error(`the starter's sample pictures: ${rooms.length} rooms, ${portraits.length} portraits`);
const excerpt = (title) => `${title}: what we learned, what it cost, and what we would do again on the next one.`;
await apply(
  [
    { type: 'collection.create', collectionId: 'posts' },
    ...posts.map(([title, publishedAt, draft, author], i) => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_post${String(i).padStart(2, '0')}`,
      title,
      publishedAt,
      draft,
      author,
      ...(i % 5 === 3 ? {} : { featuredImage: rooms[i % rooms.length], excerpt: excerpt(title) }),
      body: [title]
    })),
    { type: 'entry.create', collectionId: 'team', entryId: 'en_team02', title: 'Mere Tane', draft: false, featuredImage: portraits[0] },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_team03', title: 'Sam Okafor', draft: false, featuredImage: portraits[1] },
    { type: 'collection.create', collectionId: 'projects', name: 'Projects', singularName: 'Project', kind: 'structured' }
  ],
  'Start the blog'
);
await apply(
  ['Renovations', 'Studio news'].map((label) => ({
    type: 'collection.createTerm',
    collectionId: 'posts',
    taxonomyId: 'categories',
    label
  })),
  'Add categories'
);

// The project's collections, at the sidebar's top level (or, without one, its collection menu).
await toCollections();
await shot('collections-panel', '.posts-panel', BOTH, {
  keepPointer: !(await panel
    .locator('[data-collection]')
    .first()
    .isVisible()
    .catch(() => false))
});
if (
  await win
    .locator('.menu')
    .first()
    .isVisible()
    .catch(() => false)
) {
  await win.keyboard.press('Escape');
  await pause(200);
}

await showCollection('Posts');
await panel.locator('[data-post]').first().waitFor({ timeout: 15000 });
await openRow('Kōwhai Street apartment');
await win.locator('.post-body').waitFor({ timeout: 20000 });
await pause(800);
await shot('blog-open-panel', '.posts-panel [data-post]', BOTH);
await shot('blog-open-window', '.post-bar', LIGHT, { full: true });
// Keyboard focus in the list: on the row after the open one, then back on the open one (its outline and the panel's
// moat inside it). Arrows only move focus; nothing opens.
await row('Kōwhai Street apartment').focus();
await win.keyboard.press('ArrowDown');
await pause(250);
await shot('blog-focus-next-panel', '.posts-panel [data-post]:not(.selected):focus-visible', LIGHT);
await win.keyboard.press('ArrowUp');
await pause(250);
await shot('blog-focus-open-panel', '.posts-panel [data-post].selected:focus-visible', BOTH);
await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
await shot('blog-hover-panel', '.posts-panel [data-post]', LIGHT, { hover: row('Five fabrics') });
// Resting on a row: its preview beside the sidebar (the picture, status, date, author, excerpt and address).
await shot('blog-preview-window', '.list-peek.rich', BOTH, { full: true, hover: row('Lighting a hallway'), wait: 900 });
{
  // The card can be reached and read: the pointer crossing onto it keeps it.
  await row('Lighting a hallway').hover();
  await win.locator('.list-peek.rich').waitFor({ timeout: 3000 });
  const card = await win.locator('.list-peek.rich').boundingBox();
  // A careful pointer: a stop in the list's edge between the row and the card, then onto the card.
  const from = await row('Lighting a hallway').boundingBox();
  await win.mouse.move(from.x + from.width + 3, from.y + from.height / 2);
  await pause(120);
  await win.mouse.move(card.x + card.width / 2, card.y + card.height / 2, { steps: 4 });
  await pause(500);
  if (!(await win.locator('.list-peek.rich').isVisible())) throw new Error('the preview card went away as the pointer reached it');
  // Escape puts it away, wherever focus is (here, the writer's text).
  await win
    .locator('.post-body')
    .first()
    .click({ position: { x: 40, y: 10 } })
    .catch(() => {});
  await win.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await pause(300);
  await win.keyboard.press('Escape');
  await pause(200);
  if (
    await win
      .locator('.list-peek.rich')
      .isVisible()
      .catch(() => false)
  )
    throw new Error('Escape left the preview card up');
}
await win.mouse.move(420, 840);
await pause(300);

const find = panel.locator('.posts-find input');
await find.click();
await win.keyboard.type('sam');
await pause(400);
await shot('blog-find-panel', '.posts-panel [data-post]', LIGHT);
await find.fill('');
await pause(200);

// The narrowest sidebar (200px), with a post open.
{
  const handle = win.locator('.seam.left .resizer');
  const b = await handle.boundingBox();
  if (!b) throw new Error('no sidebar resizer for the narrow capture');
  await win.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await win.mouse.down();
  await win.mouse.move(b.x + b.width / 2 - 60, b.y + b.height / 2, { steps: 6 });
  await win.mouse.up();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await pause(300);
  await shot('blog-narrow-panel', '.posts-panel [data-post]', LIGHT);
  const b2 = await handle.boundingBox();
  await win.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
  await win.mouse.down();
  await win.mouse.move(b2.x + b2.width / 2 + 60, b2.y + b2.height / 2, { steps: 6 });
  await win.mouse.up();
  await pause(300);
}

// Team again, now with two members' portraits: every row keeps a picture's room.
await showCollection('Team');
await panel.locator('[data-post]').first().waitFor({ timeout: 15000 });
await shot('team-pictured-panel', '.posts-panel .posts-list.pictured', BOTH);
await shot('team-preview-window', '.list-peek.rich', LIGHT, { full: true, hover: row('Mere Tane'), wait: 900 });
await win.mouse.move(420, 840);
await pause(300);

// An empty collection.
await showCollection('Projects');
await shot('empty-panel', '.posts-panel', LIGHT);
await shot('empty-window', '.posts-panel', LIGHT, { full: true });

await app.close();
cleanup();
const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`content navigation capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
