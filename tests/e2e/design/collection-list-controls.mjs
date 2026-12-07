// Design capture for a list shown from a collection, in the Inspector (CollectionListControls): the source switch, the
// sentence filter builder, order and limit, what the query finds, each item's entry fields, visitor browsing
// (CollectionBrowsing), a collection loop's query, and a collection's Index settings (CollectionIndexLayout,
// CollectionIndexSort) beside them for comparison. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/collection-list-controls.mjs
//
// A Business site gets a Team collection with a field of every kind a filter reads (text, number, yes/no, choice, date,
// reference, a grouping), seven members (one a draft), a Journal of posts, and a Team grid on Home whose People list
// is connected through the real edit pipeline. Each state is set with the same edit the Inspector sends, then
// captured cropped to the right panel around the controls. A capture checks its state's own marker at the moment it
// is taken and throws rather than write an image of anything else. Files are `{state}--{theme}.png`.
import { mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, openInspector, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('collection list controls capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'collection-list-controls');
mkdirSync(OUT, { recursive: true });
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];

const { WORK, cleanup } = scratch('design-collection-list-controls');
// Tall, so a whole connected list (query, what it finds, each item's fields, browsing) is in view at once.
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 2200 } });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

await createProject(win, { name: 'Riverside Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
const apply = async (operations, label) => {
  const r = await win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);
  if (!r?.ok) throw new Error(`${label}: ${JSON.stringify(r?.error ?? r)}`);
  await pause(400);
  return r;
};
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());

// ---- Fixtures: Team (every kind a filter reads), Projects (what a reference names), and a Journal ----
const TEAM = [
  ['en_ruiz', 'Ana Ruiz', { role: 'Architect', years: 12, senior: true, office: 'london', started: '2014-03-02' }, ['design']],
  ['en_okafor', 'Ben Okafor', { role: 'Structural engineer', years: 4, office: 'leeds', started: '2022-08-15' }, ['build']],
  ['en_patel', 'Dev Patel', { role: 'Architect', years: 7, office: 'bristol', started: '2019-01-07' }, ['design']],
  ['en_moana', 'Moana Tui', { role: 'Interior designer', years: 9, senior: true, office: 'london', started: '2017-05-22' }, ['design']],
  ['en_hart', 'Lewis Hart', { role: 'Site manager', years: 15, senior: true, office: 'leeds', started: '2011-09-01' }, ['build']],
  ['en_chen', 'Grace Chen', { role: 'Architect', years: 2, office: 'london', started: '2026-02-09' }, ['design']]
];
await apply(
  [
    {
      type: 'collection.create',
      collectionId: 'projects',
      kind: 'structured',
      singularName: 'Project',
      route: '/work/',
      pages: { detail: true, archive: true },
      fields: { client: { type: 'string', label: 'Client' } }
    },
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_mill',
      title: 'The Old Mill',
      draft: false,
      values: { client: 'Hart Family' }
    },
    {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false },
      taxonomies: { departments: { label: 'Departments', terms: { design: { label: 'Design' }, build: { label: 'Build' } } } },
      fields: {
        role: { type: 'string', label: 'Role' },
        bio: { type: 'string', label: 'Short biography', multiline: true },
        years: { type: 'number', label: 'Years with the studio', min: 0, max: 60 },
        office: {
          type: 'enum',
          label: 'Office',
          options: [
            { value: 'london', label: 'London' },
            { value: 'leeds', label: 'Leeds' },
            { value: 'bristol', label: 'Bristol' }
          ],
          default: 'london'
        },
        senior: { type: 'boolean', label: 'Senior' },
        started: { type: 'date', label: 'Start date' },
        lead: { type: 'reference', label: 'Lead on', collection: 'projects' }
      }
    },
    ...TEAM.map(([entryId, title, values, departments]) => ({
      type: 'entry.create',
      collectionId: 'team',
      entryId,
      title,
      draft: false,
      values: { ...values, bio: `${title.split(' ')[0]} joined the studio in ${values.started.slice(0, 4)}.` },
      terms: { departments }
    })),
    {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_draft',
      title: 'Sam Rivers',
      draft: true,
      values: { role: 'Architect', years: 1, office: 'london', started: '2026-11-03' },
      terms: { departments: ['design'] }
    },
    { type: 'collection.create', collectionId: 'posts', name: 'Journal' },
    ...[
      ['Choosing paint for a north-facing room', '2026-10-02'],
      ['Kōwhai Street apartment: before and after', '2026-09-14'],
      ['Lighting a hallway with no windows', '2026-08-03'],
      ['How we price a renovation', '2026-03-11']
    ].map(([title, publishedAt], i) => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_post${i}`,
      title,
      publishedAt,
      draft: false,
      excerpt: title,
      body: [title]
    }))
  ],
  'Collections for the capture'
);
await apply(
  [{ type: 'collection.update', collectionId: 'posts', archiveSort: { field: 'publishedAt', direction: 'desc' } }],
  'Sort the Journal'
);

let st = (await snapshot()).state;
const home = { kind: 'page', id: st.site.homePageId };
const inserted = await apply([{ type: 'node.insert', owner: home, parentId: null, componentId: 'team.grid' }], 'Team grid');
const gridId = inserted.results[0].nodeId;
const FIELDS = { name: 'title', role: 'field.role', bio: 'field.bio' };
const connect = (source, label) => apply([{ type: 'instance.setListSource', owner: home, nodeId: gridId, prop: 'people', source }], label);

// ---- Capture ----
const panel = '#dock-panel-inspect';
/** Select `nodeId` in Layers, opening each of its `parents` (outermost first) as a person would. */
async function select(nodeId, parents = []) {
  const rail = win.locator('.rail [aria-label="Layers"]');
  if ((await rail.getAttribute('aria-pressed')) !== 'true') await rail.click();
  const row = (id) => win.locator(`.layers-tree [data-node="${id}"]`).first();
  for (const id of parents) {
    await row(id).waitFor({ timeout: 15000 });
    if ((await row(id).getAttribute('aria-expanded')) === 'false') await row(id).locator('.tree-toggle').click();
    await pause(200);
  }
  await row(nodeId).click();
  await openInspector(win);
  await pause(500);
}

/**
 * Capture the right panel's width around `target` (the top of `from` to the bottom of `to`) in each theme; `verify`
 * must hold at the moment of capture, and the whole span must be inside the panel's scrolled view.
 */
async function shot(state, target, verify, { themes = BOTH, to } = {}) {
  const top = win.locator(target).first();
  const end = to ? win.locator(to).last() : top;
  await top.waitFor({ timeout: 20000 });
  await top.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await pause(250);
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await win.mouse.move(4, 4);
    await pause(300);
    if (!(await verify().catch(() => false))) {
      await win.screenshot({ path: join(OUT, `FAILED-${state}.png`) });
      throw new Error(`state "${state}" (${theme}) did not render; refusing to write`);
    }
    const dock = await win.locator(panel).boundingBox();
    const a = await top.boundingBox();
    const b = await end.boundingBox();
    if (!dock || !a || !b) throw new Error(`state "${state}" (${theme}) has no box; refusing to write`);
    const y0 = Math.max(dock.y, a.y - 20);
    const y1 = Math.min(dock.y + dock.height, b.y + b.height + 20);
    if (a.y < dock.y - 1 || b.y + b.height > dock.y + dock.height + 1)
      throw new Error(`state "${state}" (${theme}) is not wholly in the panel's view; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({
      path,
      clip: { x: Math.floor(dock.x), y: Math.floor(y0), width: Math.ceil(dock.width), height: Math.ceil(y1 - y0) }
    });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
const source = `${panel} [data-list-source="people"]`;
const text = (sel) => win.locator(sel).first().innerText();

// Only the Content section open, so the list is the panel's subject.
await win.evaluate(() => {
  for (const k of Object.keys(localStorage)) if (k.startsWith('section:')) localStorage.removeItem(k);
  localStorage.setItem('section:content', '1');
});
await select(gridId);

// 1. Its own items: the switch, over the list's item editor.
await shot(
  'own',
  source,
  async () => (await win.locator(`${source} [role="radio"][aria-checked="true"]`).innerText()).includes('Its own items'),
  { themes: LIGHT }
);

// 2. Connected, nothing narrowed yet: the first thing an author sees after choosing A collection.
await connect({ query: { collectionId: 'team' }, fields: FIELDS }, 'Show Team');
await shot('connected', source, async () => /^Shows 6 /.test(await text(`${source} .cq-found`)));

// 3. The sentence filter builder: one filter of each kind, then order and limit.
const FILTERS = {
  collectionId: 'team',
  where: [
    { field: 'field.role', op: 'contains', value: 'Architect' },
    { field: 'field.years', op: 'gte', value: 3 },
    { field: 'field.senior', op: 'eq', value: true },
    { field: 'field.office', op: 'in', value: ['london', 'leeds'] },
    { field: 'field.started', op: 'lt', value: 'today' },
    { field: 'terms.departments', op: 'eq', value: 'design' }
  ],
  sort: [{ field: 'field.started', direction: 'desc' }],
  limit: 6
};
await connect({ query: FILTERS, fields: FIELDS }, 'Narrow Team');
const clauses = async (n) => (await win.locator(`${source} .cq-filter`).count()) === n;
/** Opens filter `i` (from 0), so its field, test and value show under its sentence. */
const openFilter = async (i) => {
  const head = win.locator(`${source} [data-clause="${i}"] .list-editor-head > button.title`);
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  await pause(300);
};
const opened = async (i) =>
  (await win.locator(`${source} [data-clause="${i}"] .list-editor-head > button.title`).getAttribute('aria-expanded')) === 'true';
await openFilter(4);
await shot('filters', `${source} .cq`, async () => (await clauses(6)) && (await opened(4)));

// 3b. Editing the last filter with the result card scrolled away: its count is held at the top of the Inspector. A
// window of an ordinary height, so the Inspector scrolls.
await win.setViewportSize({ width: 1440, height: 900 });
await pause(500);
await openFilter(5);
const last = win.locator(`${source} [data-clause="5"]`);
await last.evaluate((el) => {
  const scroller = el.closest('.insp-body, .panel-body') ?? el.parentElement;
  const card = document.querySelector('#dock-panel-inspect [data-list-source="people"] .cq-found');
  // The card's bottom just under the selection header, so the held count is stuck and the last filter is in view.
  const head = document.querySelector('#dock-panel-inspect .insp-head')?.getBoundingClientRect().bottom ?? 0;
  if (scroller && card) scroller.scrollTop += card.getBoundingClientRect().bottom - head + 40;
});
await pause(400);
{
  const held = win.locator(`${source} .cq-held-btn`);
  const visible = await held.evaluate((el) => getComputedStyle(el).visibility === 'visible').catch(() => false);
  if (!visible || !(await opened(5))) {
    await win.screenshot({ path: join(OUT, 'FAILED-filters-held.png') });
    throw new Error('state "filters-held" did not render; refusing to write');
  }
  const dock = await win.locator(panel).boundingBox();
  const b = await last.boundingBox();
  if (!dock || !b || b.y + b.height > dock.y + dock.height) throw new Error('state "filters-held": the last filter is not in view');
  const path = join(OUT, 'filters-held--light.png');
  await win.screenshot({
    path,
    clip: { x: Math.floor(dock.x), y: Math.floor(dock.y), width: Math.ceil(dock.width), height: Math.ceil(b.y + b.height + 20 - dock.y) }
  });
  written.push(path);
  console.log('wrote', path);
}
await win.setViewportSize({ width: 1440, height: 2200 });
await pause(500);

// 4. The same at the panel's narrowest.
const seam = win.getByRole('separator', { name: 'Resize right panel' });
await seam.focus();
await win.keyboard.press('Home');
await pause(600);
const narrow = async () => Math.round((await win.locator(panel).boundingBox()).width) <= 302;
await openFilter(3);
await shot('filters-narrow', `${source} .cq`, async () => (await clauses(6)) && (await opened(3)) && (await narrow()), { themes: LIGHT });
await seam.focus();
await win.keyboard.press('ArrowLeft');
await win.keyboard.press('ArrowRight');
await win
  .locator(panel)
  .click({ position: { x: 4, y: 4 } })
  .catch(() => {});
await pause(400);
await seam.dblclick();
await pause(600);
if (Math.round((await win.locator(panel).boundingBox()).width) < 316)
  throw new Error('the right panel did not return to its default width');

// 5. A query that finds nothing published.
await connect(
  { query: { collectionId: 'team', where: [{ field: 'field.role', op: 'eq', value: 'Astronaut' }] }, fields: FIELDS },
  'Find no one'
);
await shot('found-none', `${source} .cq`, async () => (await text(`${source} .cq-found`)).includes('No published team members match'), {
  themes: LIGHT
});

// 6. Visitors browsing the list, with what the collection lets them use.
await apply(
  [{ type: 'collection.update', collectionId: 'team', browse: { search: true, filters: ['terms.departments', 'field.office'] } }],
  'Team browsing'
);
await connect({ query: { collectionId: 'team', sort: [{ field: 'title' }] }, fields: FIELDS, browse: true }, 'Browse Team');
await shot('browse', `${source} .cq-map`, async () => (await win.locator(`${source} .cq-browse fieldset`).count()) > 0, {
  to: `${source} .cq-browse`
});

// 7. A collection loop on a page: its query, what it finds, and its Entries section.
st = (await snapshot()).state;
const box = await apply([{ type: 'node.insert', owner: home, parentId: null, primitive: 'container' }], 'Loop box');
const looped = await apply(
  [
    {
      type: 'node.insert',
      owner: home,
      parentId: box.results[0].nodeId,
      primitive: 'repeat',
      query: { collectionId: 'posts', sort: [{ field: 'publishedAt', direction: 'desc' }], limit: 3 }
    }
  ],
  'Latest posts loop'
);
const loopId = looped.results[0].nodeId;
const heading = await apply([{ type: 'node.insert', owner: home, parentId: loopId, primitive: 'heading', text: 'Title' }], 'Loop heading');
await apply(
  [{ type: 'node.setBinding', owner: home, nodeId: heading.results[0].nodeId, field: 'text', binding: { $item: 'title' } }],
  'Bind the heading'
);
await win.evaluate(() => localStorage.setItem('section:loop-source', '1'));
await select(loopId, [box.results[0].nodeId]);
await shot('loop', `${panel} .section:has(.cq)`, async () => /^Shows 3 /.test(await text(`${panel} .cq-found`)), {
  themes: LIGHT
});

// 8. For comparison: the Journal's Index settings in the Pages panel, whose Sort and Browsing the list's mirror.
await win.locator('.rail [aria-label="Pages"]').click();
await pause(500);
const toggle = win.getByRole('button', { name: 'Index settings of Journal' });
if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
await pause(500);
const index = win.locator('#pages-collection-index-posts');
await index.scrollIntoViewIfNeeded();
await pause(300);
for (const theme of LIGHT) {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await win.mouse.move(900, 2100);
  await pause(300);
  if (!(await win.locator('[data-testid="index-sort-direction-posts"]').isVisible()))
    throw new Error(`state "index" (${theme}) has no sort direction; refusing to write`);
  const side = await win.locator('.side-panel').boundingBox();
  const b = await index.boundingBox();
  const path = join(OUT, `index--${theme}.png`);
  await win.screenshot({
    path,
    clip: { x: Math.floor(side.x), y: Math.floor(b.y - 10), width: Math.ceil(side.width), height: Math.ceil(b.height + 20) }
  });
  written.push(path);
  console.log('wrote', path);
}

if (errors.length) throw new Error(`page errors: ${errors.join('\n')}`);
await win.evaluate(() => window.builder.projects.close());
await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png') && !f.startsWith('FAILED-')).length;
console.log(`collection list controls capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
