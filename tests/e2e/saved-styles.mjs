// The personal style library across projects, against the real app (#5312): Site styles saved in one project are
// listed in another's Site styles, reviewed against it before anything changes (a style whose name that project
// already uses comes in beside it), applied as one change, and taken back whole by one Undo. A color scheme of the
// author's own (#5601) is added from the Style variations grid, chosen there as one change, and kept across reopening.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step, showStylesSection } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('saved-styles');
const { app, win, errors } = await launch(WORK);
const library = join(WORK, 'userdata', 'saved-styles');

const snapshot = () => win.evaluate(async () => await window.builder.project.snapshot());
const tokens = async () => (await snapshot()).state.tokens;
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
const applied = async () => (await snapshot()).history.entries.filter((e) => e.applied).length;
const dialog = win.locator('[data-testid="saved-styles"]');
const openLibrary = async () => {
  await showStylesSection(win, 'tok-basics');
  const variations = win.getByRole('group', { name: 'Style variations' });
  await variations.waitFor();
  assert.deepEqual(
    await variations
      .locator('.ss-variation-name')
      .evaluateAll((names) => names.filter((n) => n.scrollWidth > n.clientWidth).map((n) => n.textContent)),
    [],
    'the default dock shows every variation name in full'
  );
  await win.locator('[data-saved-styles-open]').click();
  await dialog.waitFor();
};

step('Project A: brand, spacing, its own colours and a dark palette, saved to the library from Site styles');
await createProject(win, { name: 'Coast Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
await apply(
  [
    { type: 'token.create', group: 'color', label: 'Sea', value: '#0a7a8f' },
    { type: 'token.create', group: 'color', label: 'Badge', value: { token: 'color.custom-sea' } },
    { type: 'token.set', tokenId: 'color.brand', value: { token: 'color.custom-sea' } },
    { type: 'token.set', tokenId: 'space.md', value: '20px' },
    { type: 'token.setColorScheme', mode: 'system' },
    { type: 'token.set', tokenId: 'color.custom-sea', value: '#4fd1e4', scheme: 'dark' }
  ],
  'Coast styles'
);
await openLibrary();
await dialog.getByText('Your library is empty').waitFor();
await dialog.locator('[data-saved-style-name]').fill('Coast');
await dialog.locator('[data-saved-style-save]').click();
await win.locator('.toast', { hasText: 'Saved Coast in your library' }).waitFor();
await dialog.locator('[data-saved-style="Coast"]').waitFor();
assert.equal(readdirSync(library).filter((f) => f.endsWith('.json')).length, 1, 'one saved style in the library');
await win.keyboard.press('Escape');
await dialog.waitFor({ state: 'detached' });

step('Project B: the saved style is listed, and its review names what changes before anything does');
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await createProject(win, { name: 'Harbour Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: false });
// B's own Sea is red, and its accent follows it: applying must leave both as they are.
await apply(
  [
    { type: 'token.create', group: 'color', label: 'Sea', value: '#ff0000' },
    { type: 'token.set', tokenId: 'color.accent', value: { token: 'color.custom-sea' } }
  ],
  'Harbour styles'
);
const before = await tokens();
const entries = await applied();
await openLibrary();
await dialog
  .locator('[data-saved-style="Coast"]')
  .getByRole('button', { name: /^Coast/ })
  .click();
const review = dialog.locator('[data-testid="saved-style-review"]');
await review.waitFor();
await review.locator('[data-preset-change="light:color.brand"]').waitFor();
await review.locator('[data-preset-added="color.custom-sea-2"]', { hasText: 'Sea 2' }).waitFor();
await review.locator('[data-preset-headline]', { hasText: 'the site gains a dark palette that follows the device' }).waitFor();
assert.deepEqual(await tokens(), before, 'the review changes nothing');
await win
  .locator('.modal')
  .first()
  .screenshot({ path: join(SHOTS, 'saved-styles-review.png') });

step('Apply is one change: the styles land beside B’s own, and one Undo takes them all back');
await win.locator('[data-saved-style-apply]').click();
await dialog.waitFor({ state: 'detached' });
await win.locator('.toast', { hasText: 'Coast applied.' }).waitFor();
await eventually(async () => assert.equal(await applied(), entries + 1, 'as one change'));
const after = await tokens();
assert.deepEqual(after.overrides['color.brand'], { token: 'color.custom-sea-2' });
assert.equal(after.overrides['space.md'], '20px');
assert.deepEqual(after.overrides['color.accent'], { token: 'color.custom-sea' }, 'B’s accent still follows its own Sea');
assert.equal(after.custom.find((t) => t.id === 'color.custom-sea')?.value, '#ff0000');
assert.deepEqual(after.custom.find((t) => t.id === 'color.custom-badge')?.value, { token: 'color.custom-sea-2' });
assert.equal(after.colorSchemeMode, 'system');
assert.equal(after.darkOverrides?.['color.custom-sea-2'], '#4fd1e4');
await win.locator('.toast', { hasText: 'Coast applied.' }).getByRole('button', { name: /Undo/ }).click();
await eventually(async () => assert.deepEqual(await tokens(), before, 'one Undo puts every style back'));

step('Rename and remove in the library');
await openLibrary();
await dialog.getByRole('button', { name: 'Manage Coast' }).click();
await win.getByRole('menuitem', { name: /^Rename/ }).click();
await dialog.getByRole('textbox', { name: 'New name for Coast' }).fill('Coastline');
await dialog.getByRole('button', { name: 'Rename', exact: true }).click();
const renamed = dialog.locator('[data-saved-style="Coastline"]');
await renamed.waitFor();
await eventually(async () =>
  assert.ok(
    await renamed.locator('[data-saved-style-pick]').evaluate((el) => el === document.activeElement),
    'focus returns to the renamed card'
  )
);
await dialog.getByRole('button', { name: 'Manage Coastline' }).click();
await win.getByRole('menuitem', { name: /^Remove/ }).click();
await renamed.locator('[data-saved-style-remove]').click();
await dialog.getByText('Your library is empty').waitFor();
await eventually(async () =>
  assert.equal(
    await win.evaluate(() => document.activeElement?.textContent?.trim()),
    'Your library is empty',
    'focus lands on the empty library'
  )
);
assert.equal(readdirSync(library).filter((f) => f.endsWith('.json')).length, 0, 'the library is empty');

step('A color scheme of the author’s own (#5601): added from the Style variations grid, chosen as one change, kept across reopening');
await win.keyboard.press('Escape');
await dialog.waitFor({ state: 'detached' });
await apply([{ type: 'token.set', tokenId: 'color.brand', value: '#1f4e79' }], 'Harbour blue');
const variations = win.getByRole('group', { name: 'Style variations' });
await variations.locator('[data-variation-add]').click();
const schemeDialog = win.locator('[data-testid="color-scheme-dialog"]');
await schemeDialog.waitFor();
await schemeDialog.locator('[data-scheme-name]').fill('Harbour blue');
await win.locator('[data-scheme-confirm]').click();
await win.locator('.toast', { hasText: 'Added Harbour blue to Style variations' }).waitFor();
const ownCard = variations.locator('[data-own-scheme="Harbour blue"]');
await ownCard.waitFor();
assert.equal(readdirSync(library).filter((f) => f.endsWith('.json')).length, 1, 'the scheme is in the library');
const ownTile = ownCard.locator('button.ss-variation');
await eventually(async () => assert.equal(await ownTile.getAttribute('aria-pressed'), 'true', 'the site has its colors'));
await win.locator('.ss-variations').screenshot({ path: join(SHOTS, 'own-color-scheme.png') });

await apply([{ type: 'theme.applyVariation', variationId: 'night' }], 'Night');
await eventually(async () => assert.equal(await ownTile.getAttribute('aria-pressed'), 'false'));
const onNight = await tokens();
const beforeScheme = await applied();
await ownTile.focus();
await win.keyboard.press('Enter');
await win.locator('.toast', { hasText: 'Harbour blue applied.' }).waitFor();
await eventually(async () => assert.equal(await applied(), beforeScheme + 1, 'as one change'));
const onScheme = await tokens();
assert.equal(onScheme.overrides['color.brand'], '#1f4e79');
assert.equal(onScheme.overrides['font.display'], undefined, 'Night’s display font goes with its look');
assert.equal(onScheme.variation?.name, 'Harbour blue', 'the site starts from the scheme');
await eventually(async () => assert.equal(await ownTile.getAttribute('aria-pressed'), 'true'));
await win.locator('.toast', { hasText: 'Harbour blue applied.' }).getByRole('button', { name: /Undo/ }).click();
await eventually(async () => assert.deepEqual(await tokens(), onNight, 'one Undo puts Night back'));

step('The scheme is still offered after closing and reopening, and is removed from its menu');
const harbourDir = (await snapshot()).dir;
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await win.evaluate((dir) => window.builder.projects.open(dir), harbourDir);
await showStylesSection(win, 'tok-basics');
await ownCard.waitFor();
await ownCard.getByRole('button', { name: 'Manage Harbour blue' }).click();
await win.getByRole('menuitem', { name: /^Remove/ }).click();
await win.locator('[data-scheme-confirm]').click();
await ownCard.waitFor({ state: 'detached' });
assert.equal(readdirSync(library).filter((f) => f.endsWith('.json')).length, 0, 'the library is empty again');

assert.deepEqual(errors, [], 'no page errors');
await app.close();
cleanup();
console.log('\nsaved-styles e2e passed');
