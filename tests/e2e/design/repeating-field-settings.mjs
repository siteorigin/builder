// Design capture for a list field's settings in a collection's settings dialog (CollectionSchemaDialog's ListCells, #6843):
// what belongs to one row, what belongs to a choice inside it, and where the next field begins. Opt-in only, never part
// of `npm run test:e2e`, and it never saves the settings it changes:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/repeating-field-settings.mjs
//
// A Journal of articles has a saved Workshop dates list (a session name, a room chosen from three, a seat count and a
// ticket link) and a saved two-field Ingredients list, with a field after each; an article fills in two workshops. A
// News collection has the same two lists built from Add a field, before the first save. All in a laptop window
// (1280x800). A capture checks the state's own marker is on screen and throws rather than write an image of anything
// else. Files are `{state}--{theme}.png`, cropped to the dialog (or the writer's details) with a margin.
// DESIGN_CAPTURE_THEMES=light,dark narrows or widens the themes of the states that take both.
import { mkdirSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { launch, openInspector, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('repeating field settings capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
const BOTH = process.env.DESIGN_CAPTURE_THEMES ? process.env.DESIGN_CAPTURE_THEMES.split(',') : ['light', 'dark'];
const LIGHT = ['light'];

const { WORK, cleanup } = scratch('design-repeating-field');
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1280, height: 800 } });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await win.emulateMedia({ reducedMotion: 'reduce' });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

const created = await win.evaluate((o) => window.builder.projects.create(o), {
  name: 'Fernhill Cooking School',
  parentDir: join(WORK, 'sites'),
  starter: 'business',
  sampleImages: false
});
if (!created.ok) throw new Error(`Project creation failed: ${created.message ?? JSON.stringify(created)}`);
await win.waitForSelector('.editor');
const apply = async (operations, label) => {
  const r = await win.evaluate(([o, l]) => window.builder.project.apply({ operations: o }, { label: l }), [operations, label]);
  if (!r?.ok) throw new Error(`${label}: ${JSON.stringify(r?.error ?? r)}`);
  return r;
};

const rooms = [
  { value: 'teaching-kitchen', label: 'Teaching kitchen' },
  { value: 'library', label: 'Library' },
  { value: 'courtyard', label: 'Courtyard' }
];
await apply(
  [
    {
      type: 'collection.create',
      collectionId: 'journal',
      kind: 'editorial',
      name: 'Journal',
      singularName: 'Post',
      route: '/journal/',
      pages: { detail: true, archive: true },
      fields: {
        subtitle: { type: 'string', label: 'Subtitle', description: 'A line under the title on the post’s page.' },
        workshops: {
          type: 'list',
          label: 'Workshop dates',
          itemLabel: 'Workshop',
          titleField: 'sessionName',
          fields: {
            sessionName: { type: 'string', label: 'Session name' },
            room: { type: 'enum', label: 'Room', options: rooms, default: 'teaching-kitchen' },
            seats: { type: 'number', label: 'Seats' },
            ticket: { type: 'link', label: 'Ticket' }
          },
          default: []
        },
        ingredients: {
          type: 'list',
          label: 'Ingredients',
          itemLabel: 'Ingredient',
          titleField: 'name',
          fields: { name: { type: 'string', label: 'Name' }, amount: { type: 'string', label: 'Amount' } },
          default: []
        },
        credit: { type: 'string', label: 'Photo credit' }
      }
    },
    {
      type: 'entry.create',
      collectionId: 'journal',
      entryId: 'en_spring',
      title: 'Spring workshops at Fernhill',
      draft: false,
      values: {
        subtitle: 'Two hands-on mornings for home cooks planning a new kitchen.',
        workshops: [
          {
            id: 'i_k3j9x2ab',
            sessionName: 'Plan a kitchen island',
            room: 'teaching-kitchen',
            seats: 16,
            ticket: { type: 'none', target: '' }
          },
          { id: 'i_m7q2w8cd', sessionName: 'Design a reading nook', room: 'library', seats: 12, ticket: { type: 'none', target: '' } }
        ]
      }
    },
    {
      type: 'collection.create',
      collectionId: 'news',
      kind: 'editorial',
      name: 'News',
      singularName: 'Story',
      route: '/news/',
      pages: { detail: true, archive: true },
      fields: { subtitle: { type: 'string', label: 'Subtitle' } }
    }
  ],
  'Collections for the capture'
);

/** The box `sel` with a margin of the window around it, so its edge and shadow read. */
async function clip(sel, margin = 24) {
  const box = await win.locator(sel).last().boundingBox();
  if (!box) throw new Error(`nothing to crop to: ${sel}`);
  const size = win.viewportSize();
  const x = Math.max(0, Math.floor(box.x - margin));
  const y = Math.max(0, Math.floor(box.y - margin));
  return {
    x,
    y,
    width: Math.min(size.width - x, Math.ceil(box.width + margin * 2)),
    height: Math.min(size.height - y, Math.ceil(box.height + margin * 2))
  };
}

/** Capture `within` (the dialog by default) in each theme; `check` must be visible inside it at the moment of capture. */
async function shot(state, check, themes = BOTH, within = '.modal') {
  const box = win.locator(within).last();
  await box.waitFor({ timeout: 15000 });
  for (const theme of themes) {
    await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await win.mouse.move(4, 4);
    await pause(300);
    if (
      !(await box
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      // The whole window, named as a failure, so what rendered instead can be seen.
      await win.screenshot({ path: join(OUT, `FAILED-${state}--${theme}.png`) });
      throw new Error(`"${state}" (${theme}): "${check}" is not on screen; refusing to write`);
    }
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await clip(within) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
const body = () => win.locator('.modal .modal-body').last();
/** Scroll the dialog's body so `sel` starts `above` pixels under its top. */
const scrollTo = (sel, above = 0) =>
  body()
    .locator(sel)
    .first()
    .evaluate((el, above) => {
      const scroller = el.closest('.modal-body');
      scroller.scrollTop += el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - above;
    }, above);
const dismiss = async () => {
  await win.keyboard.press('Escape');
  await pause(250);
  if (await win.locator('.modal').count()) {
    await win.locator('.modal .modal-head [aria-label="Close"]').last().click();
    await pause(250);
  }
  if (await win.locator('.modal').count()) throw new Error('a dialog did not close');
};

await win.locator('.rail [aria-label="Content"]').click();
/** Content lists the collections; one opened shows its entries, with Back to the list and its options beside its name. */
const openSchema = async (id) => {
  const options = win.locator(`[data-testid="collection-options-${id}"]`);
  const row = win.locator(`.content-collection[data-collection="${id}"]`);
  await win
    .locator(`[data-testid="collection-options-${id}"], .posts-back, .content-collection[data-collection="${id}"]`)
    .first()
    .waitFor({ timeout: 15000 });
  if (!(await options.count())) {
    if (!(await row.count())) await win.locator('.posts-back').click();
    await row.click();
  }
  await options.click();
  await win.getByRole('menuitem', { name: /Collection settings/ }).click();
  await win.locator('.modal').waitFor();
  await pause(400);
};
/** Open (or close) field `name`'s settings from its row. */
const toggleField = async (sel) => {
  await body().locator(`${sel} .cs-field-toggle`).first().click();
  await pause(150);
};
/** The settings of the list field in row `sel`: what one row is called, its title, and the fields of a row. */
const list = (sel) => body().locator(`${sel} .cs-list`).first();
const cellLabel = (sel, i) => list(sel).locator('.cs-cell').nth(i).locator('input').first();
/** Add a field of `kind` (its menu's name) to the collection; it opens, as `new-{n}`. */
const addField = async (kind) => {
  await body().getByRole('button', { name: 'Add a field', exact: true }).click();
  await win.getByRole('menuitem', { name: kind, exact: true }).click();
  await pause(300);
};
/** Build a list field's rows as an author does: its label, what one row is called, then each field of a row. */
async function buildList(sel, label, item, cells, title) {
  await body().locator(`${sel} .cs-field-body input`).first().fill(label);
  await list(sel).getByLabel('One row is called').fill(item);
  for (const [i, c] of cells.entries()) {
    if (i > 0) {
      await list(sel)
        .getByRole('button', { name: /^Add a field to / })
        .click();
      await pause(150);
    }
    await cellLabel(sel, i).fill(c.label);
    if (c.kind) await list(sel).locator('.cs-cell').nth(i).locator('select').first().selectOption(c.kind);
    if (c.options) {
      const cell = list(sel).locator('.cs-cell').nth(i);
      for (const [j, o] of c.options.entries()) {
        if (j >= (await cell.locator('[data-option] input.input').count())) {
          await cell.getByRole('button', { name: 'Add an option' }).click();
          await pause(100);
        }
        await cell.locator('[data-option] input.input').nth(j).fill(o);
      }
    }
  }
  await list(sel)
    .getByLabel(/A row’s title is/)
    .selectOption({ label: title });
  await pause(200);
}

// ---- Journal: both lists saved, as an author revisiting them finds them ----
await openSchema('journal');
await scrollTo('section[aria-labelledby$="-fields"]', 8);
await shot('fields-closed', '[data-field="workshops"]', LIGHT);
await toggleField('[data-field="workshops"]');
await scrollTo('[data-field="workshops"]', 40);
await shot('workshop-saved-head', '[data-field="workshops"] .cs-list');
// Down at Room's options, Seats, Ticket, where the list ends and the next field begins.
await scrollTo('[data-field="workshops"] .cs-cell:nth-child(2)', 72);
await shot('workshop-saved-room', '[data-field="workshops"] .cs-cell:nth-child(2) [data-option]');
await scrollTo('[data-field="workshops"] .cs-cell:nth-child(4)', 72);
await shot('workshop-saved-end', '[data-field="ingredients"]', LIGHT);
await toggleField('[data-field="workshops"]');
await toggleField('[data-field="ingredients"]');
await scrollTo('[data-field="ingredients"]', 40);
await shot('ingredients-saved', '[data-field="ingredients"] .cs-list', LIGHT);
await dismiss();

// ---- News: the same two lists built from Add a field, before the first save ----
await openSchema('news');
await addField('List');
await buildList('[data-row="new-1"]', 'Ingredients', 'Ingredient', [{ label: 'Name' }, { label: 'Amount' }], 'Name');
await scrollTo('[data-row="new-1"]', 40);
await shot('ingredients-new', '[data-row="new-1"] .cs-list', LIGHT);
await toggleField('[data-row="new-1"]');
await addField('List');
await buildList(
  '[data-row="new-2"]',
  'Workshop dates',
  'Workshop',
  [
    { label: 'Session name' },
    { label: 'Room', kind: 'enum', options: rooms.map((r) => r.label) },
    { label: 'Seats', kind: 'number' },
    { label: 'Ticket', kind: 'link' }
  ],
  'Session name'
);
await scrollTo('[data-row="new-2"]', 40);
await shot('workshop-new-head', '[data-row="new-2"] .cs-list', LIGHT);
await scrollTo('[data-row="new-2"] .cs-cell:nth-child(2)', 72);
await shot('workshop-new-room', '[data-row="new-2"] .cs-cell:nth-child(2) [data-option]');
// Save refused for a field of a row with no label: it is marked where it is.
await cellLabel('[data-row="new-2"]', 2).fill('');
await win.locator('[data-testid="schema-save"]').click();
await pause(500);
await shot('workshop-refused', '[data-row="new-2"] [aria-invalid="true"]', LIGHT);
await dismiss();

// ---- For reference: the writer's view of the same list, a post's details with the second workshop open ----
if (await win.locator('.posts-back').count()) await win.locator('.posts-back').click();
await win.locator('.content-collection[data-collection="journal"]').click();
await win.locator('.entry-list [data-entry="en_spring"] .entry-list-title').first().click();
await win.locator('.post-writer-holder').waitFor({ timeout: 20000 });
await openInspector(win);
const details = win.locator('#dock-panel-inspect .post-entry-details .post-details:not(.post-seo, .post-translations)').first();
await details.waitFor({ timeout: 20000 }).catch(async (e) => {
  await win.screenshot({ path: join(OUT, 'FAILED-writer.png') });
  throw e;
});
if (
  !(await details
    .locator('[data-testid="entry-list-workshops"]')
    .isVisible()
    .catch(() => false))
)
  await details.locator('.section-head').first().click();
const writerList = details.locator('[data-testid="entry-list-workshops"]');
await writerList.waitFor({ timeout: 10000 });
await writerList.locator('.list-editor-item').nth(1).locator('.list-editor-head button.title').first().click();
await pause(400);
await writerList.evaluate((el) => el.scrollIntoView({ block: 'center' }));
await pause(200);
await shot('writer-reference', '.list-editor-item[data-open]', LIGHT, '#dock-panel-inspect [data-testid="entry-list-workshops"]');

if (errors.length) throw new Error(`page errors: ${errors.join('\n')}`);
await win.evaluate(() => window.builder.projects.close());
await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`repeating field settings capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
