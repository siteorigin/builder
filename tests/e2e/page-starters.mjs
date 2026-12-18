// Page layouts (#512, theme content): Add page starts a page Blank, or from one of the site theme's page layouts (its
// introduction is the default), built from the theme's sections; never as a dated article (#2318). A multi-section starter is one
// undo step, header link and all. An empty page, and a page that has only its title, offer Write with AI: the AI panel
// opens about that page with the message box focused, ready for pasted copy, before a provider is connected too.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step } from './harness.mjs';

const { WORK, cleanup } = scratch('page-starters');
let { app, win, errors } = await launch(WORK);
const allErrors = [];
try {
  let frame = await createProject(win, { name: 'Tidewater Bakery', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

  const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
  const form = win.locator('#pages-add-form');
  const startsWith = form.getByRole('combobox', { name: 'Starts with' });
  const navBox = form.getByRole('checkbox', { name: 'Header menu', exact: true });
  const pageRow = (title) => win.locator('.side-panel-view:not([hidden]) .pages-list [data-page]', { hasText: title }).first();
  const pageByTitle = async (title) => Object.values((await snapshot()).state.pages).find((p) => p.title === title);
  /** The page's sections, as the components they place. */
  const sectionsOf = async (title) => {
    const { state } = await snapshot();
    const page = Object.values(state.pages).find((p) => p.title === title);
    return page.rootIds.map((id) => state.components[page.nodes[id].definitionId].componentId);
  };
  const headerLinks = async (part = 'header') => {
    const { state } = await snapshot();
    const header = state.site.shell[part];
    return header.nodes[header.rootIds[0]].props.links.map((l) => l.label);
  };
  const addPage = async (title, starter) => {
    await win.locator('.pages-head-add').click();
    await form.getByRole('textbox', { name: 'New page title' }).fill(title);
    await startsWith.selectOption(starter);
    await form.getByRole('button', { name: 'Add page' }).click();
    await pageRow(title).waitFor();
    await form.waitFor({ state: 'detached' });
  };
  const composer = () => win.locator('.composer textarea');
  // Focused, and writable once the project's conversation has loaded.
  const composerFocused = () =>
    eventually(async () =>
      assert.deepEqual(
        await win.evaluate(() => [
          document.activeElement === document.querySelector('.composer textarea'),
          document.querySelector('.composer textarea')?.readOnly
        ]),
        [true, false],
        'the message box has focus'
      )
    );
  const chatOpen = () => eventually(async () => assert.equal(await win.locator('#editor-ai').isVisible(), true, 'the AI column is open'));
  const scopeIs = (title) =>
    eventually(async () =>
      assert.equal(await win.locator('.composer .scope-chip').getAttribute('aria-label'), `What the AI may change: ${title}`)
    );
  /** Hide the AI column, so the next Write with AI has to open it. */
  const leaveChat = async () => {
    const toggle = win.locator('.rail-right [data-rail="ai"]');
    if ((await toggle.getAttribute('aria-pressed')) === 'true') await toggle.click();
    await eventually(async () => assert.equal(await win.locator('#editor-ai').isVisible(), false));
  };

  step('Add page offers Blank and the theme’s page layouts, with the page introduction first chosen');
  await win.locator('.pages-head-add').click();
  const layouts = await win.evaluate(() =>
    window.builder.app.catalogue().then((c) => c.packs.find((p) => p.id === 'foundation').pageLayouts.map((l) => l.name))
  );
  // News is written as posts (#2318): no dated article to start, and no publication date to give.
  assert.deepEqual(await startsWith.locator('option').allInnerTexts(), ['Blank', ...layouts]);
  assert.deepEqual(await startsWith.locator('optgroup').evaluateAll((g) => g.map((x) => x.label)), ['Foundation layouts']);
  assert.equal(await startsWith.inputValue(), 'foundation/intro');
  // The layout is named for its one section, so the note doesn't name it again, and says the page starts with the title
  // alone, as the layout leaves its introduction empty (#4053).
  assert.equal(await form.locator('#pages-add-starter-note').innerText(), 'The page title on its own, ready for the sections you add.');
  await startsWith.selectOption('foundation/services');
  assert.equal(
    await form.locator('#pages-add-starter-note').innerText(),
    'An introduction, a grid of services and a passage of text on a soft background. Starts with Page introduction, Services grid and Text section.',
    'the note names the theme’s sections'
  );
  assert.equal(await navBox.isChecked(), true, 'a top-level page joins the header menu');
  await startsWith.selectOption('');
  assert.equal(await form.getByLabel('Publication date').count(), 0);
  assert.equal(await navBox.isChecked(), true, 'a blank page joins the menu');
  // A blank site of one page has no menu to itself (#6866), so the form says Home's link comes with the new page's.
  assert.deepEqual(await headerLinks(), []);
  await form.getByText('The header menu and footer links are empty, so a link to Home joins too.', { exact: true }).waitFor();
  await form.getByRole('button', { name: 'Cancel' }).click();
  await form.waitFor({ state: 'detached' });

  step('Blank makes a page with no sections, and the canvas offers Write with AI');
  await addPage('Wholesale', '');
  assert.deepEqual(await sectionsOf('Wholesale'), []);
  assert.deepEqual(await headerLinks(), ['Home', 'Wholesale']);
  assert.deepEqual(await headerLinks('footer'), ['Home', 'Wholesale']);
  // The same first actions sit in the page card when it fits, or in the canvas strip when the measured room is short.
  const startActions = win.locator('[data-testid="canvas-empty-page"], [data-testid="canvas-start-strip"]').first();
  await startActions.waitFor({ timeout: 30000 });
  // The card is in the page before its buttons are: wait for them, not only for it. The card offers the theme's opening
  // sections first (an inner page's introduction leading, #6759); the strip, only the other ways in.
  await eventually(async () => {
    const ways = await startActions.getByRole('button').allInnerTexts();
    const card = ['Page introduction', 'Centered hero', 'Split hero', 'Browse all sections', 'Write with AI'];
    assert.ok(
      [card, ['Add a section', 'Write with AI']].some((w) => JSON.stringify(w) === JSON.stringify(ways)),
      `the first steps: ${JSON.stringify(ways)}`
    );
  });

  step('with no AI provider, Write with AI still opens a message box for the page’s copy');
  await startActions.getByRole('button', { name: 'Write with AI' }).click();
  await chatOpen();
  await composerFocused();
  await scopeIs('Wholesale');
  await win.keyboard.type('Cafés and restaurants can order daily.');
  assert.equal(await composer().inputValue(), 'Cafés and restaurants can order daily.', 'the copy goes straight into the box');
  await win.getByRole('button', { name: 'Use your own key or local model', exact: true }).waitFor();
  await composer().fill('');

  step('with a provider connected, Write with AI focuses the message box about the empty page');
  // A placeholder key, never sent: no message is sent in this script.
  await win.evaluate(() => window.builder.ai.setKey('openai', 'sk-e2e-placeholder-never-sent'));
  await win.reload();
  await win.waitForSelector('.editor');
  frame = win.frameLocator('.frame-box iframe');
  await leaveChat();
  await startActions.waitFor({ timeout: 30000 });
  await startActions.getByRole('button', { name: 'Write with AI' }).click();
  await chatOpen();
  await composerFocused();
  await scopeIs('Wholesale');
  await win.keyboard.type('Order by 4pm');
  assert.equal(await composer().inputValue(), 'Order by 4pm');
  assert.equal(
    await win.getByRole('button', { name: 'Use your own key or local model', exact: true }).count(),
    0,
    'the provider is connected now'
  );
  await composer().fill('');

  step('a page with only its introduction offers Write with AI in the strip');
  await leaveChat();
  await addPage('Our ovens', 'foundation/intro');
  assert.deepEqual(await sectionsOf('Our ovens'), ['intro.page']);
  await eventually(async () => assert.equal((await frame.locator('main h1').first().innerText()).trim(), 'Our ovens'), 30000);
  const strip = win.getByTestId('canvas-start-strip');
  await strip.waitFor({ timeout: 30000 });
  assert.match(await strip.innerText(), /Start this page/);
  await strip.getByRole('button', { name: 'Write with AI' }).click();
  await chatOpen();
  await composerFocused();
  await scopeIs('Our ovens');

  for (const [title, starter, sections] of [
    ['What we bake', 'foundation/services', ['intro.page', 'features.grid', 'content.text']],
    ['Find us', 'foundation/contact', ['intro.page', 'contact.details', 'contact.form']]
  ]) {
    step(`${starter}: the page and its sections come in one step, and one Undo takes them all away`);
    await leaveChat();
    const before = (await snapshot()).state;
    await addPage(title, starter);
    assert.deepEqual(await sectionsOf(title), sections);
    assert.equal((await headerLinks()).at(-1), title, 'the page joined the header menu');
    await eventually(async () => assert.equal((await frame.locator('main h1').first().innerText()).trim(), title), 30000);
    assert.equal(await win.getByTestId('canvas-start-strip').count(), 0, 'a built page offers no first steps');
    await win.getByRole('button', { name: `Undo Add page ${title}` }).click();
    await eventually(async () => assert.equal(await pageByTitle(title), undefined, 'the page is gone'));
    const after = (await snapshot()).state;
    assert.deepEqual(after.pages, before.pages, 'every page is as it was');
    assert.deepEqual(after.site, before.site, 'the page order and header menu are as they were');
    assert.deepEqual(Object.keys(after.components).sort(), Object.keys(before.components).sort(), 'no section stays installed');
  }

  allErrors.push(...errors);
  assert.deepEqual(allErrors, [], 'no uncaught errors in the editor');
} finally {
  await app.close();
  cleanup();
}
console.log('\npage-starters: passed');
