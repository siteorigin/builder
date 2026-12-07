// Design capture for a collection's settings dialog (CollectionSchemaDialog) on its own, in each of the states that
// carry design weight. Opt-in only, never part of `npm run test:e2e`, and it never saves the settings:
//
//   npm run build && DESIGN_CAPTURE=1 DESIGN_CAPTURE_DIR=/abs/out node tests/e2e/design/collection-settings.mjs
//
// A Business site gets a data-only Team collection (the fields a team grid shows), a Projects collection with pages,
// groupings and a field of every kind that has settings of its own, and a Posts collection of articles. Each dialog is opened
// from the Content panel the way a person opens it. A capture checks the state's own marker is on screen and throws
// rather than write an image of anything else. Files are `{state}--{theme}.png`, cropped to the dialog with a margin.
// DESIGN_CAPTURE_THEMES=light,dark narrows or widens the themes of the states that take both.
import { mkdirSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { launch, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('collection settings capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR;
if (!OUT || !isAbsolute(OUT)) throw new Error('DESIGN_CAPTURE_DIR must be an absolute path outside the repository');
mkdirSync(OUT, { recursive: true });
const BOTH = process.env.DESIGN_CAPTURE_THEMES ? process.env.DESIGN_CAPTURE_THEMES.split(',') : ['light', 'dark'];
const LIGHT = ['light'];

const { WORK, cleanup } = scratch('design-collection-settings');
const { app, win, errors } = await launch(WORK, {}, { viewport: { width: 1440, height: 1000 } });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await win.emulateMedia({ reducedMotion: 'reduce' });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

// The dialog needs the project, not its preview: the editor is enough, however long the preview takes to start.
const created = await win.evaluate((o) => window.builder.projects.create(o), {
  name: 'Riverside Studio',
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
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());

await apply(
  [
    {
      type: 'collection.create',
      collectionId: 'team',
      kind: 'structured',
      singularName: 'Team member',
      hasBody: false,
      pages: { detail: false, archive: false },
      fields: {
        role: { type: 'string', label: 'Role' },
        department: { type: 'string', label: 'Department', description: 'As it is written on the office door.' },
        photo: { type: 'image', label: 'Photo' },
        featured: { type: 'boolean', label: 'Featured' }
      }
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ruiz', title: 'Ana Ruiz', draft: false, values: { role: 'Architect' } },
    {
      type: 'collection.create',
      collectionId: 'projects',
      kind: 'structured',
      singularName: 'Project',
      route: '/work/',
      pages: { detail: true, archive: true },
      taxonomies: {
        sectors: { label: 'Sectors', terms: { homes: { label: 'Homes' }, civic: { label: 'Civic' } } },
        materials: { label: 'Materials', terms: {} }
      },
      fields: {
        client: { type: 'string', label: 'Client', description: 'The person or company the project was for.' },
        summary: { type: 'string', label: 'Short summary for the index and search results', multiline: true },
        year: { type: 'number', label: 'Year finished', min: 1990, max: 2040 },
        sector: {
          type: 'enum',
          label: 'Sector',
          options: [
            { value: 'homes', label: 'Homes' },
            { value: 'civic', label: 'Civic' },
            { value: 'retail', label: 'Retail and hospitality' }
          ],
          default: 'homes'
        },
        lead: { type: 'reference', label: 'Project lead', collection: 'team' },
        facts: {
          type: 'list',
          label: 'Key facts',
          itemLabel: 'Fact',
          titleField: 'name',
          fields: { name: { type: 'string', label: 'Name' }, value: { type: 'string', label: 'Value' } },
          default: []
        },
        hero: { type: 'image', label: 'Hero picture' }
      }
    },
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_mill',
      title: 'The Old Mill',
      draft: false,
      values: { client: 'Hart Family', year: 2024 }
    },
    // The Business starter has no blog: Posts is the collection a site's articles go in.
    { type: 'collection.create', collectionId: 'posts' }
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
    )
      throw new Error(`"${state}" (${theme}): "${check}" is not on screen; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, clip: await clip(within) });
    written.push(path);
    console.log('wrote', path);
  }
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
const body = () => win.locator('.modal .modal-body').last();
const scrollBody = (to) => body().evaluate((el, to) => (el.scrollTop = to === 'end' ? el.scrollHeight : to), to);
const scrollTo = (sel) =>
  body()
    .locator(sel)
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'start' }));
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
    .waitFor({ timeout: 15000 })
    .catch(async (e) => {
      await win.screenshot({ path: join(OUT, 'FAILED-panel.png') });
      throw e;
    });
  if (!(await options.count())) {
    if (!(await row.count())) await win.locator('.posts-back').click();
    await row.click();
  }
  await options.click();
  await win.getByRole('menuitem', { name: /Collection settings/ }).click();
  await win.locator('.modal').waitFor();
  await pause(400);
};

/** Open field `name`'s settings from its row. */
const openField = async (name) => {
  await body().locator(`[data-field="${name}"] .cs-field-toggle`).click();
  await body().locator(`[data-field="${name}"] .cs-field-body`).waitFor();
};

// ---- Team: records with no pages, four plain fields (the dialog as most people first see it) ----
await openSchema('team');
await shot('team-top', 'input[maxlength="80"]');
await scrollBody('end');
await shot('team-end', 'text=Groupings');
// Two fields opened: their settings under the row, and Remove at the foot.
await openField('role');
await openField('department');
await scrollTo('[data-field="role"]');
await shot('team-open', '[data-field="department"] .cs-field-body', LIGHT);
// A field added and not yet saved: it opens, and its kind can still change.
await body().getByRole('button', { name: 'Add a field' }).click();
await win.getByRole('menuitem', { name: 'Choice' }).click();
await pause(400);
await scrollTo('[data-row="new-1"]');
await shot('team-new-field', '[data-row="new-1"] .cs-field-body', LIGHT);
// Save refused for a field with no label: the field is marked and its label takes focus.
const roleLabel = body().locator('[data-field="role"] .cs-field-body input').first();
await roleLabel.fill('');
await win.locator('[data-testid="schema-save"]').click();
await pause(400);
await shot('team-refused', '[data-field="role"] [aria-invalid="true"]', LIGHT);
await roleLabel.fill('Role');
// The collection's own settings changed while the dialog was open: Save is refused in the dialog, which offers to
// reload. (An entry added meanwhile is not a reason: Save goes on top of it.)
await apply([{ type: 'collection.update', collectionId: 'team', singularName: 'Person' }], 'Team renamed its entries meanwhile');
await win.locator('[data-testid="schema-save"]').click();
await pause(400);
await shot('team-error', '[role="alert"]', LIGHT);
await dismiss();

// ---- Projects: fields of every kind with settings, a list field, groupings, pages, search engines ----
await openSchema('projects');
await shot('projects-top', '[data-field="facts"]');
for (const name of ['client', 'year', 'sector', 'lead', 'facts']) await openField(name);
await scrollTo('[data-field="client"]');
await shot('projects-fields', '[data-field="year"] .cs-field-body');
await scrollTo('[data-field="sector"]');
await shot('projects-choice', '[data-field="sector"] .cs-field-body', LIGHT);
await scrollTo('[data-field="facts"]');
await shot('projects-list', '[data-field="facts"] .cs-field-body', LIGHT);
await scrollTo('section[aria-labelledby$="-pages"]');
await shot('projects-pages', 'text=A page listing them all');
// Index cards chosen here, and the feed chosen for this collection rather than left to its kind.
await body().getByRole('switch', { name: 'Choose the facts on index cards' }).click();
await body().getByRole('radio', { name: 'Listed', exact: true }).click();
await pause(300);
await scrollTo('section[aria-labelledby$="-pages"]');
await shot('projects-pages-chosen', 'text=Feed items carry', LIGHT);
// Closed again, the rows say which are on the cards; the reference left open says why it cannot be added.
for (const name of ['client', 'year', 'sector', 'facts']) await body().locator(`[data-field="${name}"] .cs-field-toggle`).click();
await scrollBody(0);
await scrollTo('section[aria-labelledby$="-fields"]');
await shot('projects-cards', '.cs-check-why', LIGHT);
// A search-engine type that reads facts from the fields.
await body().locator('section[aria-labelledby$="-seo"] select').first().selectOption('Product');
await pause(300);
await scrollBody('end');
await shot('projects-seo', 'text=Prices are in');
// An address the engine refuses (Home's): said at the Address field, which takes focus, with the footer pointing to it.
await body().getByLabel('Address', { exact: true }).fill('/');
await win.locator('[data-testid="schema-save"]').click();
await pause(500);
await shot('projects-address-refused', 'section[aria-labelledby$="-pages"] [aria-invalid="true"]', LIGHT);
await dismiss();

// ---- Articles: the site's blog ----
await openSchema('posts');
await shot('articles-top', 'input[maxlength="80"]', LIGHT);
await dismiss();

// ---- A new collection of the author's own, from the Content sidebar's Add a collection ----
if (await win.locator('.posts-back').count()) await win.locator('.posts-back').click();
await win.locator('.posts-panel .posts-head-add').click();
await win.locator('.posts-panel .content-starter-custom').click();
const custom = win.locator('.posts-panel form[aria-label="New collection"]');
await custom.waitFor();
await custom.locator('input').first().fill('Events');
await custom.locator('input').nth(1).fill('Event');
await pause(300);
await shot('add-custom', 'form[aria-label="New collection"] input', BOTH, '.side-panel');
await custom.locator('input').first().press('Escape');
await pause(300);
if (await win.locator('.posts-panel .content-add-cancel').count()) await win.locator('.posts-panel .content-add-cancel').click();

// ---- For comparison: the Pages sidebar's Collections section and a Site settings card, the treatments to match ----
await win.locator('.rail [aria-label="Pages"]').click();
await win.locator('.side-panel-view:not([hidden]) .pages-collections').waitFor({ timeout: 15000 });
await pause(400);
await shot('ref-pages-collections', '.pages-collections', LIGHT, '.side-panel');
if (!(await win.locator('.site-settings-view').isVisible())) await win.locator('[data-rail="site"]').first().click();
await win.locator('.site-settings-view .ssv-group:not([hidden])').waitFor({ timeout: 15000 });
await pause(400);
await shot('ref-site-settings', '.ssv-card, .section', LIGHT, '.site-settings-view .ssv-group:not([hidden])');

if (errors.length) throw new Error(`page errors: ${errors.join('\n')}`);
await win.evaluate(() => window.builder.projects.close());
await app.close();
cleanup();

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`collection settings capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
