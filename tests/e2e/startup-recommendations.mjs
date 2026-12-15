// The startup assistant's recommended designs in the built app (#5340), with the large signed gallery catalogue
// (tests/e2e/fixtures/gallery-catalogue.ts) and a local OpenAI-compatible server in this process as the model,
// scripted reply by reply: the assistant recommends Foundation's Studio in its Night style with a name for the site,
// ahead of two designs to download. Only the installed design gets a badge. Preview opens it in that style, and
// Start with Studio there opens New project on naming the site with the name suggested; Back returns to the
// preview. The card's own Start with Studio does the same from Welcome, and Create makes the project, which opens
// in the editor in the theme, kit, style and name recommended.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { eventually, launch, scratch, step } from './harness.mjs';
import { MockOpenAIServer, textReply, toolCallReply } from '../unit/mock-openai-server.ts';

const { WORK, SHOTS, cleanup } = scratch('startup-recommendations');
const server = await new MockOpenAIServer().start();
let app;
let passed = false;

try {
  step('the gallery catalogue, written for this run');
  const fixture = join(WORK, 'catalogue');
  // tsx's CLI run by this Node with no shell, so a WORK path with spaces reaches it whole on every platform.
  const made = spawnSync(
    process.execPath,
    [
      join('node_modules', 'tsx', 'dist', 'cli.mjs'),
      '--tsconfig',
      'tsconfig.node.json',
      'tests/e2e/fixtures/gallery-catalogue.ts',
      fixture
    ],
    { encoding: 'utf8', timeout: 120000 }
  );
  assert.equal(made.status, 0, `the catalogue is written: ${made.error?.message ?? made.stderr}`);

  const launched = await launch(WORK, { SITEORIGIN_CATALOGUE_FIXTURE: fixture });
  app = launched.app;
  const { win, errors } = launched;
  await win.evaluate(
    (baseURL) =>
      window.builder.app.setSettings({
        ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native' } }
      }),
    server.baseURL
  );
  await win.reload();
  await win.waitForSelector('.welcome');

  step('the assistant recommends a design, shown as a card');
  server.script(
    toolCallReply('recommend_designs', {
      designs: [
        {
          themeId: 'foundation',
          kitId: 'studio',
          variation: 'night',
          rationale: 'A calm studio site with room for your pots.',
          suggestedSiteName: 'Clay & Kiln'
        },
        { themeId: 'cinder', kitId: 'workshop', rationale: 'Show the pieces you make alongside the story of your workshop.' },
        { themeId: 'lumen', kitId: 'boutique', rationale: 'Put your pots first with a shop and a way to get in touch.' }
      ]
    }),
    textReply('Studio suits a pottery studio, in its Night style.')
  );
  // The finder is a column beside Home in a window this wide, open from the start.
  const finder = win.locator('.welcome-finder');
  const box = finder.getByRole('textbox', { name: 'Describe the site you want' });
  await box.waitFor();
  await box.fill('A site for my pottery studio, Clay & Kiln');
  await box.press('Enter');
  const designs = finder.getByRole('region', { name: 'Recommended designs' });
  const card = designs.getByRole('listitem', { name: 'Studio', exact: true });
  await card.waitFor({ timeout: 60000 });
  assert.deepEqual(await designs.locator('.design-name strong').allInnerTexts(), ['Studio', 'Workshop', 'Boutique']);
  assert.equal(await card.locator('.design-theme-name').innerText(), 'Foundation theme', 'its theme');
  assert.equal(await card.locator('.design-installed').count(), 1, 'installed');
  assert.equal(await designs.locator('.design-installed').count(), 1, 'only the theme already on this computer');
  assert.equal(await card.locator('.finder-rec-style-name').innerText(), 'In its Night style', 'in the style recommended');
  assert.equal(await card.locator('.finder-rec-why').innerText(), 'A calm studio site with room for your pots.', 'and why');
  await win.screenshot({ path: join(SHOTS, 'startup-recommendation-card.png') });
  await designs.getByRole('button', { name: 'Next design' }).click();
  await eventually(async () => assert.equal(await designs.locator('.finder-rec-count').innerText(), '2 of 3'));
  await designs.getByRole('button', { name: 'Previous design' }).click();
  await eventually(async () => assert.equal(await designs.locator('.finder-rec-count').innerText(), '1 of 3'));

  step('Preview opens it in place beside Home in its style, and Start with Studio there names the site as suggested');
  await card.getByRole('button', { name: 'Preview Studio', exact: true }).click();
  const themes = win.getByRole('region', { name: 'Studio preview' });
  await themes.waitFor();
  await eventually(async () =>
    assert.equal(await themes.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked'), 'true', 'in the Night style')
  );
  await themes.getByRole('button', { name: 'Start with Studio' }).click();
  const newProject = win.getByRole('dialog', { name: 'New project' });
  await newProject.waitFor();
  assert.equal(await newProject.getByText('Step 2 of 2: Name your site').count(), 1, 'it opens on naming the site');
  assert.equal(await newProject.getByLabel('Site name').inputValue(), 'Clay & Kiln', 'with the name suggested');
  await newProject.getByRole('button', { name: 'Back', exact: true }).click();
  await newProject.waitFor({ state: 'detached' });
  // Opened from Home, its Back goes Home.
  await themes.getByRole('button', { name: 'Back to Home' }).click();
  await themes.waitFor({ state: 'detached' });

  step('the card’s Start with Studio names the site, and Create opens the project in the editor');
  await card.getByRole('button', { name: 'Start with Studio', exact: true }).click();
  await newProject.waitFor();
  assert.equal(await newProject.getByLabel('Site name').inputValue(), 'Clay & Kiln', 'the name suggested');
  await newProject.getByRole('button', { name: 'Create project' }).click();
  await win.waitForSelector('.editor', { timeout: 180000 });
  const snapshot = await win.evaluate(() => window.builder.project.snapshot());
  assert.equal(snapshot.state.site.name, 'Clay & Kiln', 'made under the name suggested');
  assert.equal(snapshot.state.site.themeId, 'foundation', 'from the theme recommended');
  assert.equal(snapshot.state.tokens.variation?.id, 'night', 'in the style recommended');
  const titles = Object.values(snapshot.state.pages).map((p) => p.title);
  for (const title of ['Home', 'Work', 'Process', 'About', 'Contact']) assert.ok(titles.includes(title), `with the Studio kit’s ${title}`);
  // The project can be open while the canvas still shows a placeholder. Check the recommended style on the live page.
  const home = win.frameLocator('.canvas[data-frame="ready"] .frame-wrap:not([inert]) iframe').locator('main h1').first();
  await home.waitFor({ timeout: 90000 });
  const background = await home.evaluate((heading) => getComputedStyle(heading).getPropertyValue('--so-color-background').trim());
  assert.equal(background, snapshot.state.tokens.overrides['color.background'], 'Home uses the recommended background');
  await win.screenshot({ path: join(SHOTS, 'startup-recommendation-editor.png') });

  // The model was asked twice: once for the recommendation, once for the answer after it.
  assert.equal(server.requests.filter((r) => r.method === 'POST').length, 2, 'two requests to the model');
  assert.deepEqual(errors, [], 'no uncaught errors in the editor');
  passed = true;
} finally {
  await app?.close().catch(() => undefined);
  await server.stop().catch(() => undefined);
  if (passed) {
    cleanup();
    console.log('\nstartup-recommendations: passed');
  }
}
