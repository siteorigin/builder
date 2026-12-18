// Design capture for the rule that shows a part of a collection's layout on only some entries (#6854): the rule, the
// entry the layout is shown with, and how many entries show it, read together in the Inspector. A Journal site from the
// Foundation kit, given a list field of workshop dates (two rows on the planning post, one of them online), a
// "Workshop dates" container in the reading column shown on posts whose categories are "Planning", its "Workshops"
// heading shown on posts with workshop dates, a note in each workshop row shown where its place is "Online", and the
// excerpt shown only where the author's name is "Faye Arendse". Captured: each rule on a post it hides the part on and
// on one that shows it, the simple check, the rule inside a row, a part with no rule, "is not", the section closed, a
// value refused and one awaited, a long list of rows, a condition set by hand, and the whole window once.
// Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/layout-visibility-rule.mjs
//
// Runs headless. Every fixture change goes through the app's own apply seam, and every selection and switch through
// its controls. Each capture is verified on screen after it settles; a state that did not render throws instead of
// writing a plausible-looking wrong image. Inspector captures are cropped to the Inspector at twice CSS pixels. Files
// are named `{state}--{theme}.png`.
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { _electron as electron } from 'playwright';
import { createProject, launchEnv } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('layout visibility rule capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-visibility-rule-')));
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const STRIP = '[data-testid="template-strip"]';
const SAMPLE = '[data-testid="template-sample"]';

const app = await electron.launch({ args: ['.'], env: launchEnv(WORK), timeout: 90000 });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 1100 });
const cdp = await win.context().newCDPSession(win);
await win.waitForSelector('.welcome', { timeout: 90000 });
const written = [];
const pause = (ms) => win.waitForTimeout(ms);
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
async function apply(operations, label) {
  const r = await win.evaluate(({ operations, label }) => window.builder.project.apply({ operations }, { label }), { operations, label });
  if (!r?.ok) throw new Error(`${label} failed: ${JSON.stringify(r?.error ?? r)}`);
  await pause(300);
  return r.results ?? [];
}

/** Capture in each theme once `check` holds: the Inspector alone (at twice CSS pixels), or the whole window. */
async function shot(state, check, { themes = BOTH, whole = false } = {}) {
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme });
    await pause(300);
    await win.mouse.move(2, 2);
    await pause(300);
    const ok = await check();
    if (!ok) throw new Error(`state "${state}" (${theme}) did not render; refusing to write`);
    const vp = win.viewportSize();
    const box = whole
      ? { x: 0, y: 0, width: vp.width, height: vp.height }
      : await win.evaluate(() => {
          const r = document.querySelector('.insp')?.getBoundingClientRect();
          // The Inspector to its own foot, without the status bar under it.
          return r && r.width > 100 ? { x: r.x, y: r.y, width: r.width, height: Math.min(r.bottom, window.innerHeight) - r.y } : null;
        });
    if (!box) throw new Error(`state "${state}" (${theme}): no Inspector to capture`);
    const { data } = await cdp.send('Page.captureScreenshot', {
      format: 'png',
      clip: { ...box, scale: whole ? 1 : 2 }
    });
    const path = join(OUT, `${state}--${theme}.png`);
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

// ---- The Journal kit, with its sample photos, and the rules the issue sets ----
const frame = await createProject(win, {
  name: 'Fieldwork Journal',
  parentDir: join(WORK, 'sites'),
  starter: 'journal',
  sampleImages: true
});
await pause(1500);
let { state } = await snapshot();
const [collectionId, collection] =
  Object.entries(state.collections).find(([, c]) => c.settings.template && Object.keys(c.entries).length > 2) ?? [];
if (!collectionId) throw new Error('the journal kit has no collection with a layout');
const owner = { kind: 'template', id: collectionId };
const entries = Object.values(collection.entries);
const terms = (e) => e.terms?.categories ?? [];
const planning = entries.find((e) => terms(e).includes('planning'));
const colour = entries.find((e) => terms(e).includes('colour'));
const small = entries.find((e) => e !== planning && e !== colour);
if (!planning || !colour || !small) throw new Error(`expected planning, colour and a third post among ${entries.length}`);

// A list field of workshop dates; the planning post has two, one in the studio and one online.
await apply(
  [
    {
      type: 'collection.update',
      collectionId,
      fields: {
        workshops: {
          type: 'list',
          label: 'Workshop dates',
          itemLabel: 'Workshop',
          titleField: 'when',
          default: [],
          fields: { when: { type: 'string', label: 'Date', required: true }, place: { type: 'string', label: 'Place' } }
        },
        // A text field no post has filled in yet: a comparison on it waits for the value to compare with.
        venue: { type: 'string', label: 'Venue', default: '' }
      }
    }
  ],
  'Workshop dates field'
);
await apply(
  [
    {
      type: 'entry.update',
      collectionId,
      entryId: planning.id,
      values: {
        workshops: [
          { id: 'i_feb', when: 'Saturday 6 February', place: 'Studio, Cape Town' },
          { id: 'i_mar', when: 'Saturday 13 March', place: 'Online' }
        ]
      }
    },
    // The colour post is Faye Arendse's: the one post the excerpt's rule shows it on.
    { type: 'entry.update', collectionId, entryId: colour.id, authors: [{ credit: 'Faye Arendse' }] }
  ],
  'Workshops and an author'
);
({ state } = await snapshot());
const tree = state.collections[collectionId].settings.template;
const nodeWith = (pred) => Object.values(tree.nodes).find(pred);
const excerpt = nodeWith((n) => n.text?.$entry === 'excerpt');
const body = nodeWith((n) => n.text?.$entry === 'body');
const column = nodeWith((n) => Array.isArray(n.children) && body && n.children.includes(body.id));
if (!excerpt || !column) throw new Error('the article layout has no excerpt or reading column');

// The "Workshop dates" container in the reading column, after the picture: a heading, and a repeat over the rows.
const [{ nodeId: box }] = await apply(
  [{ type: 'node.insert', owner, parentId: column.id, index: 1, primitive: 'container' }],
  'Workshop dates container'
);
const [{ nodeId: heading }, { nodeId: booking }, { nodeId: repeat }] = await apply(
  [
    { type: 'node.insert', owner, parentId: box, primitive: 'heading' },
    { type: 'node.insert', owner, parentId: box, primitive: 'paragraph' },
    { type: 'node.insert', owner, parentId: box, primitive: 'repeat', entryList: 'field.workshops' }
  ],
  'Workshops heading and rows'
);
const [{ nodeId: when }, { nodeId: place }, { nodeId: online }] = await apply(
  [
    { type: 'node.insert', owner, parentId: repeat, primitive: 'paragraph' },
    { type: 'node.insert', owner, parentId: repeat, primitive: 'paragraph' },
    { type: 'node.insert', owner, parentId: repeat, primitive: 'paragraph' }
  ],
  'Workshop row'
);
const ONLINE = 'The link comes with your booking.';
// A note with no rule of its own, inside the container: shown wherever the container is.
const BOOKING = 'Places are limited, so book early.';
await apply(
  [
    { type: 'node.rename', owner, nodeId: box, name: 'Workshop dates' },
    { type: 'node.rename', owner, nodeId: heading, name: 'Workshops' },
    { type: 'node.rename', owner, nodeId: online, name: 'Online note' },
    { type: 'node.rename', owner, nodeId: booking, name: 'Booking note' },
    { type: 'node.setContent', owner, nodeId: booking, field: 'text', value: BOOKING },
    { type: 'node.setContent', owner, nodeId: heading, field: 'text', value: 'Workshops' },
    { type: 'node.setContent', owner, nodeId: online, field: 'text', value: ONLINE },
    { type: 'node.setBinding', owner, nodeId: when, field: 'text', binding: { $item: 'when' } },
    { type: 'node.setBinding', owner, nodeId: place, field: 'text', binding: { $item: 'place' } },
    // The rules the issue reads back: an exact category comparison, a simple check, a text field, a row's cell.
    { type: 'node.setBinding', owner, nodeId: box, field: 'when', binding: { $entry: 'categories' }, eq: 'Planning' },
    { type: 'node.setBinding', owner, nodeId: heading, field: 'when', binding: { $entry: 'field.workshops' } },
    { type: 'node.setBinding', owner, nodeId: online, field: 'when', binding: { $item: 'place' }, eq: 'Online' },
    { type: 'node.setBinding', owner, nodeId: excerpt.id, field: 'when', binding: { $entry: 'author.name' }, eq: 'Faye Arendse' }
  ],
  'Rules'
);
await pause(800);
console.log('collection', collectionId, 'planning', planning.id, 'colour', colour.id, 'small', small.id);

const showPages = async () => {
  if ((await win.locator('.rail [aria-label="Pages"]').getAttribute('aria-pressed')) !== 'true')
    await win.locator('.rail [aria-label="Pages"]').click();
  await pause(300);
};
/** The band has stopped saying an entry is opening, and the page shows the entry's title. */
async function settled(entry) {
  const end = Date.now() + 40000;
  while (
    (await win
      .locator(STRIP)
      .getAttribute('aria-busy')
      .catch(() => 'true')) === 'true'
  ) {
    if (Date.now() > end) throw new Error('the layout never finished opening');
    await pause(200);
  }
  await frame.getByText(entry.title, { exact: true }).first().waitFor({ timeout: 30000 });
  await pause(1200);
}
async function showWith(entry) {
  await win.locator(SAMPLE).first().focus();
  await win.locator(SAMPLE).first().selectOption(entry.id);
  await settled(entry);
}
const shownWith = () => win.locator(SAMPLE).first().inputValue();
const clearSelection = async () => {
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  // Escape with nothing selected leaves the layout: only pressed while something is (the map's heading is not shown).
  const overview = async () => (await heading3()).startsWith('From each');
  if (await overview()) return;
  await win.keyboard.press('Escape');
  await pause(600);
  if (!(await overview())) {
    const b = await win.locator('.canvas-scroll').boundingBox();
    await win.mouse.click(b.x + 8, b.y + b.height - 8);
    await pause(600);
  }
  if (!(await overview())) throw new Error(`the selection did not clear (Inspector: ${await heading3()})`);
};
const heading3 = () => win.evaluate(() => document.querySelector('.insp-head h3')?.textContent?.trim() ?? '');
/** Select the element on the page showing `text`, as clicks on the page do, until the Inspector names it. */
async function selectText(text, name) {
  for (let i = 0; i < 6; i++) {
    await frame.getByText(text, { exact: true }).first().dispatchEvent('click');
    await win.locator('.ov-chip').first().waitFor({ timeout: 8000 });
    await pause(600);
    if ((await heading3()) === name) return pause(600);
  }
  throw new Error(`never selected ${name}`);
}
/** Select a part from the layout's map in the Inspector (with nothing selected), as for a part hidden on the page. */
async function selectFromMap(name) {
  await clearSelection();
  const part = win.locator('[data-testid="layout-parts"] button', { hasText: name }).first();
  await part.waitFor({ timeout: 10000 }).catch(async () => {
    const listed = await win.locator('[data-testid="layout-parts"] button').allTextContents();
    throw new Error(`the layout's map has no ${name} (it lists ${JSON.stringify(listed)}; Inspector: ${await heading3()})`);
  });
  await part.click();
  await pause(900);
  if ((await heading3()) !== name) throw new Error(`the map did not select ${name}`);
}
const names =
  (name, more = () => true) =>
  async () =>
    (await heading3()) === name && (await more());
const has = (text) => () => win.evaluate((t) => !!document.querySelector('.insp')?.textContent?.includes(t), text).catch(() => false);
/** The rule's result for the post on the page says this. */
const says = (text) => () =>
  win.evaluate((t) => !!document.querySelector('[data-testid="entry-rule-result"]')?.textContent?.includes(t), text).catch(() => false);

// Opened as an author does, from Pages, with the Inspector open.
await showPages();
await win.locator(`[data-testid="edit-layout-${collectionId}"]`).click();
await win.locator(STRIP).waitFor({ timeout: 20000 });
const inspectorButton = win.locator('[aria-label="Inspector"][aria-pressed]').first();
await inspectorButton.waitFor({ timeout: 10000 });
if ((await inspectorButton.getAttribute('aria-pressed')) !== 'true') await inspectorButton.click();
await win.setViewportSize({ width: 1439, height: 1099 });
await pause(400);
await win.setViewportSize({ width: 1440, height: 1100 });
await pause(800);

// 1. The post that matches neither rule: the container and the excerpt are both hidden on it.
await showWith(small);
await selectFromMap('Workshop dates');
await shot('container-hidden', names('Workshop dates', says('Planning')));
await shot('window-container-hidden', names('Workshop dates'), { themes: LIGHT, whole: true });
// The heading inside the container, hidden here by the container's rule rather than its own.
await selectFromMap('Workshops');
await shot('inside-hidden', names('Workshops', says('inside')), { themes: LIGHT });
await clearSelection();
await selectFromMap('Excerpt');
await shot('excerpt-hidden', names('Excerpt', says('Faye Arendse')));

// 2. "Show a post with it", from each: the layout shown with a post that shows the part, the part still selected.
await win.locator('[data-testid="entry-rule-show"]').click();
await settled(colour);
await shot('excerpt-shown', async () => (await names('Excerpt')()) && (await shownWith()) === colour.id, { themes: LIGHT });
await showWith(small);
await selectFromMap('Workshop dates');
await win.locator('[data-testid="entry-rule-show"]').click();
await settled(planning);
await shot('container-shown', async () => (await names('Workshop dates')()) && (await shownWith()) === planning.id, { themes: LIGHT });

// 3. On the planning post: the simple check (has workshop dates), and the rule inside each workshop row.
await selectText('Workshops', 'Workshops');
await shot('simple-check', names('Workshops', has('orkshop dates')), { themes: LIGHT });
await selectText(BOOKING, 'Booking note');
await shot('inside-shown', names('Booking note', says('Workshop dates')), { themes: LIGHT });
await selectText(ONLINE, 'Online note');
await shot('row-rule', names('Online note', says('workshops')), { themes: BOTH });

// 4. A part with no rule, shown on every post: the choice at rest.
await selectText(planning.title, 'Title');
await shot('every-post', names('Title'), { themes: LIGHT });

// 5. The excerpt's rule turned round ("is not"), passing on the planning post; then its section closed.
await selectFromMap('Excerpt');
await win.locator('[data-testid="entry-field-when-test"]').selectOption('ne');
await shot('not-equal', names('Excerpt', says('not “Faye Arendse”')), { themes: LIGHT });
const ruleHead = win.locator('.section[data-section="entry-rule"] .section-head');
await ruleHead.click();
await shot('closed', async () => (await names('Excerpt')()) && (await ruleHead.textContent())?.includes('Shown here'), { themes: LIGHT });
await ruleHead.click();

// 6. A comparison's value emptied (refused, the saved one still in use), and one waiting for its first value.
const value = win.locator('.insp-rule-test input').first();
await value.fill('');
await value.press('Tab');
await pause(600);
await shot('refused', names('Excerpt', has('still uses')), { themes: LIGHT });
await value.fill('Faye Arendse');
await value.press('Tab');
await pause(800);
await win.locator('[data-testid="entry-field-when"]').selectOption('field.venue');
await pause(800);
await win.locator('[data-testid="entry-field-when-test"]').selectOption('eq');
await pause(800);
await shot(
  'waiting',
  names('Excerpt', () => win.locator('[data-testid="entry-rule-waiting"]').isVisible()),
  { themes: LIGHT }
);

// 7. Six workshops on the planning post, two online: the row list shows both online ones and one other, the rest folded.
await apply(
  [
    {
      type: 'entry.update',
      collectionId,
      entryId: planning.id,
      values: {
        workshops: [
          { id: 'i_feb', when: 'Saturday 6 February', place: 'Studio, Cape Town' },
          { id: 'i_mar', when: 'Saturday 13 March', place: 'Online' },
          { id: 'i_apr', when: 'Saturday 10 April', place: 'Studio, Cape Town' },
          { id: 'i_may', when: 'Saturday 8 May', place: 'Studio, Stellenbosch' },
          { id: 'i_jun', when: 'Saturday 12 June', place: 'Online' },
          { id: 'i_jul', when: 'Saturday 10 July', place: 'Studio, Cape Town' }
        ]
      }
    }
  ],
  'Six workshops'
);
await pause(1200);
await selectText(ONLINE, 'Online note');
await shot('row-many', names('Online note', says('3 more workshops')), { themes: LIGHT });

// 8. A condition set by hand (a "when" and an "unless" together): said in the post's values, the controls leave it alone.
await apply(
  [
    { type: 'node.setBinding', owner, nodeId: booking, field: 'when', binding: { $entry: 'title' } },
    { type: 'node.setBinding', owner, nodeId: booking, field: 'unless', binding: { $entry: 'field.venue' } }
  ],
  'Hand-written condition'
);
await selectText(BOOKING, 'Booking note');
await shot('hand-written', names('Booking note', says('no venue')), { themes: LIGHT });

await app.close();
rmSync(WORK, { recursive: true, force: true });
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
for (const p of written) if (!files.includes(p.split('/').pop())) throw new Error(`missing capture ${p}`);
if (errors.length) console.log('page errors:', errors);
console.log(`layout visibility rule capture: ${written.length} images in ${OUT}`);
