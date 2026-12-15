// Running with no theme installed (#5060): a fresh install has none. With no theme catalogue either, there are no designs
// to lead Welcome with (#5151), so the app starts on Welcome with its own first-run picture and nothing reported as
// damage, App settings opens on every tab, its Themes tab sends a person to the Themes view for the theme catalog's
// themes (#5148), and New project says a theme is needed and
// installs the first one from a theme file. Installing the first theme and removing the last update every open
// surface at once, and a project whose theme has gone opens read-only, Site styles saying why, until it is back.
// Studio Help (#5805) answers throughout: on that first Welcome, with AI off, and with the project open either way. Its
// reader (#5809) opens from the Help menu over both, and its search (#5811) finds a section there by keyboard and by
// pointer, Back returning to the query and result. A section it reads takes the person to the place it is about
// (#5812): Welcome's import guide at WordPress, or in the project Import at WordPress and History's Saved versions, each
// focused, with nothing chosen, imported or restored, and a project open read-only saying why it can't. Welcome's assistant answers from it too (#5814): a local
// OpenAI-compatible server in this process is the model, scripted reply by reply, and asked how to bring in a
// WordPress site it reads the manual's section and changes nothing. Each answer, there and in a project's chat, cites
// that section (#5815): it opens Help at its heading, and the place the section is about, and the project's citation is
// kept with its conversation.
// The launch leaves out the committed releases (SITEORIGIN_SKIP_BUNDLED_PACKS); theme-packs.mjs is the control.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  answerChoosers,
  chooseMenu,
  createProject,
  desktopCursor,
  desktopEvents,
  desktopIntents,
  choosersShown,
  eventually,
  launch,
  openAppSettings,
  scratch,
  showRightPanel,
  step
} from './harness.mjs';
import { MockOpenAIServer, textReply, toolCallReply } from '../unit/mock-openai-server.ts';

const { WORK, SHOTS, cleanup } = scratch('no-themes');
const root = process.cwd();

step('a theme file that brings data only, to install');
const sopack = join(WORK, 'studio.sopack');
const made = spawnSync('npx', ['tsx', '--tsconfig', 'tsconfig.node.json', 'tests/e2e/fixtures/data-theme.ts', sopack], {
  cwd: root,
  encoding: 'utf8',
  shell: process.platform === 'win32'
});
assert.equal(made.status, 0, `the theme file is made: ${made.stderr}`);

step('the app starts as a fresh install does: no theme, and nothing reported as damage');
const { app, win, errors } = await launch(WORK, { SITEORIGIN_SKIP_BUNDLED_PACKS: '1' });
const installed = () => win.evaluate(async () => (await window.builder.app.catalogue()).packs.map((p) => p.id));
assert.deepEqual(await installed(), [], 'no theme is loaded');
assert.deepEqual(await win.evaluate(async () => (await window.builder.app.catalogue()).refused), [], 'no theme is reported missing');
/** Looked for in Help and found nowhere: nor, at the end, in anything the app wrote. */
const UNMATCHED = 'zxqvbnm';
/** Turns AI features on or off in App settings, as a person does, so the app and the window both know. */
async function setAi(on) {
  const welcome = win.locator('.welcome-foot').getByRole('button', { name: 'App settings' });
  if (await welcome.isVisible()) await welcome.click();
  else await openAppSettings(win);
  const dialog = win.getByRole('dialog', { name: 'App settings' });
  await dialog.getByRole('tab', { name: 'AI' }).click();
  await dialog.getByRole('switch', { name: 'AI features' }).click();
  await eventually(async () =>
    assert.equal((await win.evaluate(() => window.builder.app.getSettings())).ai.enabled, on, `AI is ${on ? 'on' : 'off'}`)
  );
  await win.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
}
/** The project, chats and view, which nothing Studio Help does changes. */
const state = () =>
  win.evaluate(async () => {
    const snapshot = await window.builder.project.snapshot();
    return {
      project: snapshot && [snapshot.workspaceKey, snapshot.state.revision, !!snapshot.readOnly],
      // A version saved, renamed or restored changes these without changing the site.
      versions: snapshot?.versions?.list?.map((v) => [v.id, v.name, !!v.pinned]) ?? null,
      chats: snapshot && (await window.builder.ai.conversations()),
      welcomeChat: await window.builder.ai.startupChatState(),
      panels: [...document.querySelectorAll('[data-rail][aria-pressed="true"]')].map((b) => b.dataset.rail),
      chosen: [...document.querySelectorAll('[aria-current], [aria-selected="true"]')].map((e) => e.textContent),
      selected: document.querySelector('.canvas')?.getAttribute('data-selected-ref') ?? null,
      welcome: !!document.querySelector('.welcome')
    };
  });
/**
 * Help › Studio Help (#5809) opens the reader over the screen on show: the topics, then a section below the fold, then an
 * article's own link and back. Escape closes it with focus back on `opener`, and nothing else has changed.
 */
/** Waits for Studio Help to show `heading` with focus on it, scrolled to it below the fold unless `below` is false. */
const landedAt = (help, where, heading, below = true) =>
  eventually(async () => {
    const at = await help.getByRole('heading', { name: heading, exact: true }).evaluate((h) => {
      const page = h.closest('.modal-body');
      const [box, head] = [page.getBoundingClientRect(), h.getBoundingClientRect()];
      return {
        focused: h === document.activeElement,
        seen: head.top >= box.top && head.bottom <= box.bottom,
        scrolled: page.scrollTop > 0
      };
    });
    assert.deepEqual(at, { focused: true, seen: true, scrolled: below || at.scrolled }, `${where}: Help is at ${heading}`);
  });
/** Selects what `locator` shows on the open project's canvas, as a click on it does. */
async function selectOnCanvas(locator) {
  await eventually(async () => {
    const frame = await win.locator('.frame-box iframe').boundingBox();
    const at = await locator.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2, vw: window.innerWidth };
    });
    const k = frame.width / at.vw;
    await win.mouse.click(frame.x + at.x * k, frame.y + at.y * k);
    assert.ok(await win.locator('.canvas').getAttribute('data-selected-ref'), 'an element is selected');
  });
}
const hasFocus = (locator) => locator.evaluate((e) => e === document.activeElement);
async function readHelp(where, opener) {
  await opener.focus();
  const before = await state();
  await chooseMenu(app, ['Help', 'Studio Help']);
  const help = win.getByRole('dialog', { name: 'Studio Help' });
  await help.getByRole('link', { name: 'Import a WordPress site', exact: true }).waitFor();
  await help.getByRole('link', { name: 'New chat, Branch and Saved versions', exact: true }).waitFor();
  const landed = (heading) => landedAt(help, where, heading);
  await help.getByRole('link', { name: 'Bring the pictures too', exact: true }).click();
  await landed('Bring the pictures too');
  await win.screenshot({ path: join(SHOTS, `help-section-${where.replaceAll(' ', '-')}.png`) });
  await help.getByRole('button', { name: 'Back', exact: true }).click();
  await help.getByRole('link', { name: 'Import a WordPress site', exact: true }).click();
  const followed = help.getByRole('link', { name: 'connect a collection to the site', exact: true });
  await followed.click();
  await landed('Keep a collection in step with the site');
  assert.doesNotMatch(await help.innerText(), /destination|importing\.wordpress|help:|\{#/, `${where}: nothing of the source shows`);
  await help.getByRole('button', { name: 'Back', exact: true }).click();
  await eventually(async () => assert.ok(await followed.evaluate((a) => a === document.activeElement), `${where}: Back is at the link`));
  await win.keyboard.press('Escape');
  await help.waitFor({ state: 'detached' });
  await eventually(async () => assert.ok(await opener.evaluate((o) => o === document.activeElement), `${where}: focus is back`));
  assert.deepEqual(await state(), before, `${where}: reading Help changed nothing`);
}
/**
 * A section of Studio Help taking the person where it is about (#5812): opened at `section` from the Help menu, its
 * `action`, pressed from the keyboard, opens `place` in Help's place with focus on what `at` names there (the WordPress
 * row, expanded and in sight, or the Saved versions tab). Escape closes it with focus back on `opener`, and nothing was
 * chosen, opened outside or changed.
 */
async function followHelp(where, opener, section, action, place, at) {
  await opener.focus();
  const before = await state();
  await chooseMenu(app, ['Help', 'Studio Help']);
  const cursor = await desktopCursor(app);
  const help = win.getByRole('dialog', { name: 'Studio Help' });
  await help.getByRole('link', { name: section, exact: true }).click();
  const heading = help.getByRole('heading', { name: section, exact: true });
  await eventually(async () => assert.ok(await heading.evaluate((h) => h === document.activeElement), `${where}: Help is at ${section}`));
  await help
    .locator('section', { has: win.getByRole('heading', { name: section, exact: true }) })
    .getByRole('button', { name: action, exact: true })
    .focus();
  await win.keyboard.press('Enter');
  await help.waitFor({ state: 'detached' });
  const dialog = win.getByRole('dialog', { name: place, exact: true });
  await placeAt(dialog, where, place, at);
  await win.screenshot({ path: join(SHOTS, `help-destination-${where.replaceAll(' ', '-')}.png`) });
  await win.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await eventually(async () => assert.ok(await opener.evaluate((o) => o === document.activeElement), `${where}: focus is back`));
  assert.deepEqual(await choosersShown(app, cursor), [], `${where}: no file was asked for`);
  assert.deepEqual(await desktopIntents(app, cursor), [], `${where}: nothing was opened outside the app`);
  assert.deepEqual(await state(), before, `${where}: following Help changed nothing`);
}
/** Waits for `dialog` (`place`) to open with focus on what `at` names: the WordPress row, expanded and in sight, or the Saved versions tab. */
async function placeAt(dialog, where, place, at) {
  await dialog.waitFor();
  await eventually(async () => {
    const focused = await dialog.evaluate((d) => {
      const a = document.activeElement;
      const box = (a.closest('.modal-body') ?? d).getBoundingClientRect();
      const r = a.getBoundingClientRect();
      return {
        inside: d.contains(a),
        role: a.getAttribute('role'),
        route: a.closest('[data-route]')?.dataset.route ?? null,
        expanded: a.getAttribute('aria-expanded'),
        selected: a.getAttribute('aria-selected'),
        name: a.textContent.trim().slice(0, 40),
        seen: r.top >= box.top && r.bottom <= box.bottom
      };
    });
    assert.deepEqual(
      focused,
      at === 'wordpress'
        ? { inside: true, role: null, route: 'wordpress', expanded: 'true', selected: null, name: focused.name, seen: true }
        : { inside: true, role: 'tab', route: null, expanded: null, selected: 'true', name: 'Saved versions', seen: true },
      `${where}: ${place} is at ${at}`
    );
    if (at === 'wordpress') assert.match(focused.name, /^WordPress/, `${where}: the row is WordPress's`);
  });
}
/**
 * An assistant's answer citing the Help it was given from (#5815): in `sources`, the row for `section`, pressed from the
 * keyboard, opens Studio Help at its heading, and Escape brings focus back to it; then the answer's `action`, when it
 * offers one, opens `place` at `at` as Help's own button does, and Escape brings focus back to the action. Nothing is
 * chosen, opened outside, asked of the model (`posts`, its requests so far) or changed.
 */
async function followSource(where, sources, section, action, place, at, posts) {
  const before = await state();
  const asked = posts();
  const cursor = await desktopCursor(app);
  const row = sources.getByRole('button', { name: new RegExp(`^${section}`) });
  await row.focus();
  await win.keyboard.press('Enter');
  const help = win.getByRole('dialog', { name: 'Studio Help' });
  await landedAt(help, where, section, false);
  await win.screenshot({ path: join(SHOTS, `help-source-${where.replaceAll(' ', '-')}.png`) });
  await win.keyboard.press('Escape');
  await help.waitFor({ state: 'detached' });
  await eventually(async () => assert.ok(await hasFocus(row), `${where}: focus is back on the source`));
  if (action) {
    const button = sources.getByRole('button', { name: action, exact: true });
    await button.focus();
    await win.keyboard.press('Enter');
    const dialog = win.getByRole('dialog', { name: place, exact: true });
    await placeAt(dialog, where, place, at);
    await win.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' });
    await eventually(async () => assert.ok(await hasFocus(button), `${where}: focus is back on the action`));
  }
  assert.deepEqual(await choosersShown(app, cursor), [], `${where}: no file was asked for`);
  assert.deepEqual(await desktopIntents(app, cursor), [], `${where}: nothing was opened outside the app`);
  assert.equal(posts(), asked, `${where}: the model was asked nothing`);
  assert.deepEqual(await state(), before, `${where}: following the answer's sources changed nothing`);
}
/** In a project that can't follow it, the section says why in place of its action, and Help stays as it was. */
async function helpSays(where, section, action, note) {
  await chooseMenu(app, ['Help', 'Studio Help']);
  const help = win.getByRole('dialog', { name: 'Studio Help' });
  await help.getByRole('link', { name: section, exact: true }).click();
  // In that section, under its heading: not somewhere else in the article.
  const part = help.locator('section', { has: win.getByRole('heading', { name: section, exact: true }) });
  await part.getByText(note, { exact: true }).waitFor();
  assert.equal(await part.getByRole('button').count(), 0, `${where}: nothing to press`);
  assert.equal(await help.getByRole('button', { name: action, exact: true }).count(), 0, `${where}: nor anywhere else`);
  await win.keyboard.press('Escape');
  await help.waitFor({ state: 'detached' });
}
/**
 * Studio Help's search (#5811): ready for typing as the reader opens, "WordPress" finds the section on importing into
 * this project, chosen by keyboard, and Back returns to the query with focus on that result; Clear brings the topics
 * back, a second search is chosen by pointer, and one that matches nothing says so. Escape empties the field and then
 * closes Help, focus back on `opener`, with nothing else changed.
 */
async function searchHelp(where, opener) {
  await opener.focus();
  const before = await state();
  await chooseMenu(app, ['Help', 'Studio Help']);
  const help = win.getByRole('dialog', { name: 'Studio Help' });
  const field = help.getByRole('searchbox', { name: 'Search Help' });
  await eventually(async () => assert.ok(await hasFocus(field), `${where}: the search is ready for typing`));
  await win.keyboard.type('WordPress');
  const results = help.locator('.help-results');
  const existing = results.getByRole('link', { name: 'Import into this project', exact: true });
  await existing.waitFor();
  await win.screenshot({ path: join(SHOTS, `help-results-${where.replaceAll(' ', '-')}.png`) });
  assert.match(await help.getByRole('status').innerText(), /^\d+ sections? match/, `${where}: the results are counted`);
  for (let i = 0; i < 10 && !(await hasFocus(existing)); i++) await win.keyboard.press('ArrowDown');
  assert.ok(await hasFocus(existing), `${where}: the keyboard reaches the result`);
  await win.keyboard.press('Enter');
  await landedAt(help, where, 'Import into this project');
  await help.getByRole('button', { name: 'Back', exact: true }).click();
  await eventually(async () => assert.ok(await hasFocus(existing), `${where}: Back is at the result`));
  assert.equal(await field.inputValue(), 'WordPress', `${where}: Back keeps the query`);
  await help.getByRole('button', { name: 'Clear search', exact: true }).click();
  await help.getByRole('link', { name: 'Import a WordPress site', exact: true }).waitFor();
  assert.ok(await hasFocus(field), `${where}: Clear leaves focus in the field`);
  await win.keyboard.type('Saved versions');
  await results.getByRole('link', { name: 'Saved versions', exact: true }).click();
  // The last section of a short article: it may fit without scrolling.
  await landedAt(help, where, 'Saved versions', false);
  await win.screenshot({ path: join(SHOTS, `help-search-${where.replaceAll(' ', '-')}.png`) });
  await help.getByRole('button', { name: 'Back', exact: true }).click();
  await field.fill(UNMATCHED);
  await help.getByRole('status').getByText(`No section matches “${UNMATCHED}”`, { exact: false }).waitFor();
  await field.focus();
  await win.keyboard.press('Escape');
  await help.getByRole('link', { name: 'Import a WordPress site', exact: true }).waitFor();
  assert.equal(await field.inputValue(), '', `${where}: Escape empties the search first`);
  await win.keyboard.press('Escape');
  await help.waitFor({ state: 'detached' });
  await eventually(async () => assert.ok(await hasFocus(opener), `${where}: focus is back`));
  assert.deepEqual(await state(), before, `${where}: searching Help changed nothing`);
}
/** Studio Help (#5805) lists, reads and searches here, as anywhere, and leaves the project, chats and view as they were. */
async function checkHelp(where) {
  const before = await state();
  const r = await win.evaluate(async (unmatched) => {
    const { help } = window.builder;
    // Given up as soon as it is asked, and its ID used again for another.
    const requestId = crypto.randomUUID();
    const dropped = help.search({ requestId, text: 'saved versions', locale: 'en' });
    const gaveUp = await help.cancelSearch(requestId);
    const list = await help.list('en');
    const read = await help.read('importing.wordpress#existing-project', 'ar');
    const gone = await help.read('importing.wordpress#gone', 'en');
    const found = await help.search({ requestId, text: 'import wordpress', locale: 'en' });
    const none = await help.search({ requestId: crypto.randomUUID(), text: unmatched, locale: 'en' });
    const refused = await help.read('../../package.json', 'en').catch((e) => String(e));
    return { gaveUp, dropped: await dropped, list, read, gone, found, none, refused };
  }, UNMATCHED);
  assert.deepEqual([r.gaveUp, r.dropped], [true, { status: 'cancelled' }], `${where}: a search given up has no hits`);
  assert.ok(
    r.list.sections?.some((s) => s.ref === 'importing.wordpress#existing-project'),
    `${where}: Help lists its sections`
  );
  assert.equal(r.read.section?.ref, 'importing.wordpress#existing-project', `${where}: a section opens`);
  assert.equal(r.gone.status, 'missing', `${where}: a section that isn't there says so`);
  assert.ok(
    r.found.hits?.some((h) => h.article === 'importing.wordpress'),
    `${where}: a search finds the article: ${JSON.stringify(r.found)}`
  );
  assert.deepEqual(r.none, { status: 'ok', hits: [] }, `${where}: a search with no match finds none`);
  assert.match(r.refused, /was refused/, `${where}: a path is no section`);
  assert.deepEqual(await state(), before, `${where}: nothing else changed`);
}
await setAi(false);

step('Help > Studio Help reads a section over Welcome with no theme and AI off, and closing returns to it');
await readHelp('Welcome', win.locator('.welcome-foot').getByRole('button', { name: 'App settings' }));

step('Studio Help › Show the WordPress import guide opens Welcome’s guide at WordPress, focused, and chooses no file');
await followHelp(
  'Welcome',
  win.locator('.welcome-foot').getByRole('button', { name: 'App settings' }),
  'Start a new project from WordPress',
  'Show the WordPress import guide',
  'More ways to import',
  'wordpress'
);

step('Studio Help’s search over Welcome with AI off finds a section by keyboard, and Back, Clear and another search keep the place');
await searchHelp('Welcome', win.locator('.welcome-foot').getByRole('button', { name: 'App settings' }));

step('Help answers on Welcome with AI off, and with it on and no provider');
await checkHelp('Welcome with AI off');
const asked = await win.evaluate(() => window.builder.ai.startupChatSend({ text: 'How do I import a site?' }));
assert.equal(asked.error?.code, 'ai-off', 'the assistant takes no question');
await setAi(true);
await checkHelp('Welcome with no theme or AI provider');

step('asked how to bring in a WordPress site, Welcome’s assistant answers from Help and changes nothing');
const server = await new MockOpenAIServer().start();
const aiBefore = (await win.evaluate(() => window.builder.app.getSettings())).ai;
await win.evaluate(
  (baseURL) =>
    window.builder.app.setSettings({
      ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native' } }
    }),
  server.baseURL
);
await win.reload();
await win.waitForSelector('.welcome');
/** Reads the section headed `heading` among those the search before it offered. */
const readHeaded = (heading) => (req) => {
  const { sections } = JSON.parse(req.body.messages.at(-1).content);
  const found = sections.find((s) => s.heading === heading);
  assert.ok(found, `Help offers "${heading}": ${JSON.stringify(sections)}`);
  return toolCallReply('read_builder_help', { section: found.section });
};
const finder = win.locator('.welcome-finder');
const before = await desktopCursor(app);
for (const [question, heading, ref, reply] of [
  [
    'Hey, how do I import my old site from WordPress?',
    'Start a new project from WordPress',
    'importing.wordpress#new-project',
    'Choose WordPress site… under Import, then pick the file.'
  ],
  [
    'And into a project I already have?',
    'Import into this project',
    'importing.wordpress#existing-project',
    'Open the project, then choose Import… from the command menu.'
  ]
]) {
  server.script(toolCallReply('search_builder_help', { query: 'import wordpress' }), readHeaded(heading), textReply(reply));
  const box = finder.getByRole('textbox', { name: 'Describe the site you want' });
  await box.waitFor();
  await box.fill(question);
  await box.press('Enter');
  await finder.getByText(reply).waitFor({ timeout: 60000 });
  // Its words are shown as they come: the answer is finished once the conversation holds it.
  const { messages } = await eventually(async () => {
    const state = await win.evaluate(() => window.builder.ai.startupChatState());
    assert.equal(state.active, null, 'the answer is finished');
    return state;
  });
  await finder.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached' });
  assert.deepEqual(messages.at(-1).helpSources, [{ ref }], 'it cites the section it read');
  assert.deepEqual(messages.at(-1).recommendations, [], 'and recommends no design');
}
await finder.getByRole('button', { name: 'Show 2 steps', exact: true }).last().click();
assert.match(await finder.locator('.activity-list').innerText(), /Searched Help[\s\S]*Read Help/, 'its steps say it looked in Help');
assert.equal(await finder.getByRole('region', { name: 'Recommended designs' }).count(), 0, 'no design is shown');
assert.equal(await win.getByRole('dialog').count(), 0, 'no dialog opened');
assert.equal(await win.evaluate(() => window.builder.project.snapshot()), null, 'no project was made');
assert.deepEqual((await desktopEvents(app, before)).entries, [], 'no file chooser, link or folder was opened');
await win.screenshot({ path: join(SHOTS, 'no-themes-welcome-help.png') });

step('each Welcome answer cites the section it was given from: it opens Help there, and Welcome’s guide at WordPress');
/** The requests the model has been sent so far. */
const posted = (mock) => () => mock.requests.filter((r) => r.method === 'POST').length;
const cited = finder.getByRole('list', { name: 'From Studio Help' });
await eventually(async () => assert.equal(await cited.count(), 2, 'both answers cite Help'));
assert.deepEqual(await cited.nth(0).locator('.location-path').allInnerTexts(), ['Start a new project from WordPress']);
assert.deepEqual(await cited.nth(1).locator('.location-path').allInnerTexts(), ['Import into this project']);
// Welcome offers its own guide, never a project's Import, and nothing names a destination.
assert.equal(await finder.getByRole('button', { name: 'Open WordPress import' }).count(), 0, 'no Import on Welcome');
assert.doesNotMatch(await finder.innerText(), /importing\.wordpress|import\.wordpress|help:/, 'no reference is shown');
await followSource(
  'Welcome answer',
  cited.nth(0),
  'Start a new project from WordPress',
  'Show the WordPress import guide',
  'More ways to import',
  'wordpress',
  posted(server)
);
await followSource('Welcome answer about a project', cited.nth(1), 'Import into this project', null, null, null, posted(server));
await finder.getByRole('button', { name: 'Clear conversation' }).click();
await eventually(async () => assert.deepEqual((await win.evaluate(() => window.builder.ai.startupChatState())).messages, [], 'cleared'));
await win.evaluate((ai) => window.builder.app.setSettings({ ai: { provider: ai.provider, models: ai.models, local: ai.local } }), aiBefore);
await win.reload();
await win.waitForSelector('.welcome');
await server.stop();

const hero = win.locator('.welcome-hero');
await hero.waitFor();
assert.equal(await win.locator('.welcome-packs').count(), 0, 'Welcome lists no theme that could not be loaded');
// No theme and no catalogue: no design to show (#5151), so the first run's picture is the app's own drawing, once the
// catalogue has been read and found to have none.
await hero.locator('.hero-art svg.sketch-pic').waitFor();
assert.equal(await hero.locator('.welcome-design, .welcome-design-place').count(), 0, 'no design is shown, or waited for');
assert.equal(await hero.locator('.hero-art img').count(), 0, 'and borrows no theme’s picture');
await win.screenshot({ path: join(SHOTS, 'no-themes-welcome.png') });

step('App settings opens on every tab, and Themes says no theme is installed');
const settings = win.getByRole('dialog', { name: 'App settings' });
const openThemes = async () => {
  await win.locator('.welcome-foot').getByRole('button', { name: 'App settings' }).click();
  await settings.waitFor();
  await settings.getByRole('tab', { name: 'Themes' }).click();
};
await win.locator('.welcome-foot').getByRole('button', { name: 'App settings' }).click();
await settings.waitFor();
// On the first show the dialog's frame is there while its panels load.
await settings.getByRole('tab', { name: 'General' }).waitFor();
const tabs = await settings.getByRole('tab').all();
assert.ok(tabs.length >= 4, 'App settings has its tabs');
for (const tab of tabs) {
  await tab.click();
  assert.equal(await tab.getAttribute('aria-selected'), 'true', `${await tab.innerText()} opens`);
}
await settings.getByRole('tab', { name: 'Themes' }).click();
await settings.getByText('No themes are installed yet.', { exact: false }).waitFor();
assert.equal(await settings.getByText('Comes with SiteOrigin Studio').count(), 0, 'no theme is said to come with the app');
assert.equal(await settings.getByText('Available themes').count(), 0, 'the theme catalog’s themes are not listed in Settings');

step('the first Settings dialog returns focus to its opener after loading its panels');
await win.keyboard.press('Escape');
await settings.waitFor({ state: 'detached' });
await eventually(async () =>
  assert.equal(
    await win
      .locator('.welcome-foot')
      .getByRole('button', { name: 'App settings' })
      .evaluate((el) => el === document.activeElement),
    true,
    'focus is back on App settings'
  )
);

step('Browse themes closes App settings for the Themes pane on Welcome');
await openThemes();
await settings.getByRole('button', { name: 'Browse themes' }).click();
await settings.waitFor({ state: 'detached' });
const themesView = win.getByRole('region', { name: 'Themes' });
await themesView.waitFor();
// No theme and no catalogue. Start on the empty gallery's first available action.
await eventually(async () =>
  assert.equal(
    await themesView
      .locator('.np-offline-actions button')
      .first()
      .evaluate((el) => document.activeElement === el),
    true,
    'the view starts on its empty gallery'
  )
);
// On Welcome the gallery is a place beside the rail. Escape backs out of previews, and Home leaves the gallery.
await win.keyboard.press('Escape');
assert.ok(await themesView.isVisible(), 'Escape leaves the gallery open');
const home = win.locator('.welcome-places').getByRole('button', { name: 'Home' });
await home.click();
await themesView.waitFor({ state: 'detached' });
await eventually(async () => assert.equal(await home.getAttribute('aria-current'), 'page', 'Home is selected again'));

step('New project says a theme is needed, and installs the first one from a file');
const dialog = win.getByRole('dialog', { name: 'New project' });
// The gallery says no theme is installed, whether the catalogue can be reached (its designs download their theme) or
// not, and offers a theme file either way.
const noTheme = dialog.locator('[data-notice="none-installed"], [data-notice="no-theme"]');
await hero.getByRole('button', { name: 'New project' }).click();
await noTheme.waitFor();
assert.match(await noTheme.innerText(), /No theme is installed yet|A theme has to be downloaded/, 'it says a theme is needed');
assert.equal(await dialog.getByRole('button', { name: 'Start from a blank site' }).count(), 0, 'nothing can be made yet');
await win.waitForTimeout(400);
await win.screenshot({ path: join(SHOTS, 'no-themes-new-project.png') });
await answerChoosers(app, [{ dialog: 'open', paths: [sopack] }]);
await dialog.getByRole('button', { name: 'Install theme from file…' }).click();
// The same dialog offers what the theme makes: it is there to make a project with.
await dialog.getByRole('button', { name: 'Start from a blank site' }).waitFor();
assert.equal(await noTheme.count(), 0, 'the note that no theme is installed has gone');
assert.deepEqual(await installed(), ['studio'], 'the theme is installed');
await win.keyboard.press('Escape');
await dialog.waitFor({ state: 'detached' });

step('App settings shows the first theme at once, and removing the last brings New project’s offer back');
await openThemes();
const row = settings.locator('.my-theme', { hasText: 'Studio' });
await row.waitFor();
assert.equal(await settings.getByText('No themes are installed yet.', { exact: false }).count(), 0, 'the empty note has gone');
await row.getByRole('button', { name: 'Remove Studio' }).click();
await win.getByRole('dialog', { name: 'Remove Studio?' }).getByRole('button', { name: 'Remove', exact: true }).click();
await settings.getByText('No themes are installed yet.', { exact: false }).waitFor();
assert.equal(await settings.locator('.my-theme').count(), 0, 'the removed theme is not listed');
await win.keyboard.press('Escape');
await settings.waitFor({ state: 'detached' });
await hero.getByRole('button', { name: 'New project' }).click();
await noTheme.waitFor();
await win.keyboard.press('Escape');
await dialog.waitFor({ state: 'detached' });

step('a project made with the theme opens read-only once the last theme is removed, and to edit once it is back');
await answerChoosers(app, [{ dialog: 'open', paths: [sopack] }]);
assert.equal((await win.evaluate(() => window.builder.app.installTheme())).ok, true, 'the theme is installed again');
const parentDir = join(WORK, 'sites');
await createProject(win, { name: 'Studio Site', parentDir, themeId: 'studio', starter: 'blank' });
const dir = join(parentDir, 'studio-site');
await checkHelp('a project open to edit');

step('asked in a project how to import from WordPress, the answer cites Help, which opens there, and Import at WordPress');
const projectServer = await new MockOpenAIServer().start();
const projectAi = (await win.evaluate(() => window.builder.app.getSettings())).ai;
await win.evaluate(
  (baseURL) =>
    window.builder.app.setSettings({
      ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native' } }
    }),
  projectServer.baseURL
);
await win.reload();
await win.waitForSelector('.editor');
if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail-right [data-rail="ai"]').click();
const chatLog = win.locator('.chat-log');
const composer = win.getByRole('textbox', { name: 'Message' });
await composer.waitFor().catch(async (e) => {
  await win.screenshot({ path: join(SHOTS, 'no-themes-project-chat-missing.png') });
  throw e;
});
await win.getByRole('button', { name: /^What your next message does: Edit/ }).click();
await win.getByRole('menuitemradio', { name: /^Ask/ }).click();
const revisionBefore = (await win.evaluate(() => window.builder.project.snapshot())).state.revision;
const projectReply = 'Choose Import from the command menu, then WordPress site, and pick the export file.';
projectServer.script(
  toolCallReply('search_builder_help', { query: 'import wordpress' }),
  readHeaded('Import into this project'),
  textReply(projectReply)
);
await composer.fill('Hey, how do I import my old site from WordPress?');
await composer.press('Enter');
await chatLog.getByText(projectReply).waitFor({ timeout: 60000 });
const projectCited = chatLog.getByRole('list', { name: 'From Studio Help' });
await projectCited.waitFor();
assert.deepEqual(await projectCited.locator('.location-path').allInnerTexts(), ['Import into this project']);
assert.equal(await win.getByRole('dialog').count(), 0, 'the answer opened no dialog');
assert.equal((await win.evaluate(() => window.builder.project.snapshot())).state.revision, revisionBefore, 'the answer changed nothing');
await win.locator('.chat').screenshot({ path: join(SHOTS, 'no-themes-project-help-answer.png') });
await followSource(
  'project answer',
  projectCited,
  'Import into this project',
  'Open WordPress import',
  'Import',
  'wordpress',
  posted(projectServer)
);

step('the project answer’s source is kept with the conversation: reopened, it opens Help and Import again, asking nothing');
const askedBefore = posted(projectServer)();
const chatDir = join(dir, '.siteorigin', 'sessions', 'chat');
await eventually(async () => {
  const saved = readdirSync(chatDir)
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => JSON.parse(readFileSync(join(chatDir, f), 'utf8')).messages ?? []);
  assert.deepEqual(
    saved.filter((m) => m.text === projectReply).map((m) => m.result?.helpSources),
    [[{ ref: 'importing.wordpress#existing-project' }]],
    'the saved conversation cites the section'
  );
});
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
const reopenedProject = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(reopenedProject.ok, `the project opens again: ${JSON.stringify(reopenedProject)}`);
await win.waitForSelector('.editor');
if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail-right [data-rail="ai"]').click();
await chatLog.getByText(projectReply).waitFor();
assert.equal(posted(projectServer)(), askedBefore, 'reopening asked the model nothing');
await followSource(
  'reopened project answer',
  chatLog.getByRole('list', { name: 'From Studio Help' }),
  'Import into this project',
  'Open WordPress import',
  'Import',
  'wordpress',
  posted(projectServer)
);
await win.evaluate(
  (ai) => window.builder.app.setSettings({ ai: { provider: ai.provider, models: ai.models, local: ai.local } }),
  projectAi
);
await projectServer.stop();

step('Help > Studio Help is the same reader over an open project with AI off, which stays as it was');
await setAi(false);
await readHelp('a project', win.locator('.rail:not(.rail-right) [data-rail][aria-pressed="true"]'));

step('Studio Help › Open WordPress import opens Import at WordPress in a project, focused, and chooses no file');
const rail = win.locator('.rail:not(.rail-right) [data-rail][aria-pressed="true"]');
await followHelp('Import', rail, 'Import into this project', 'Open WordPress import', 'Import', 'wordpress');

step('Studio Help › Open Saved versions opens History on Saved versions, focused, and saves or restores nothing');
await followHelp('History', rail, 'Saved versions', 'Open Saved versions', 'History', 'versions');

step('Studio Help’s search over an open project with AI off finds a section and leaves the project and its selection as they were');
await selectOnCanvas(win.frameLocator('.frame-box iframe').getByText('Hello', { exact: true }).first());
await searchHelp('a project', win.locator('.rail:not(.rail-right) [data-rail][aria-pressed="true"]'));
await setAi(true);

step('the open project keeps its theme, and opens read-only once that has gone');
// The open project's theme is never removed from under it.
assert.equal((await win.evaluate(() => window.builder.app.removeTheme('studio'))).ok, false, 'the open project’s theme stays');
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
assert.equal((await win.evaluate(() => window.builder.app.removeTheme('studio'))).ok, true, 'the last theme is removed');
assert.deepEqual(await installed(), [], 'no theme is loaded');
const opened = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(opened.ok, `the project opens: ${JSON.stringify(opened)}`);
await win.waitForSelector('.editor');
const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
assert.match((await snapshot())?.readOnly?.reason ?? '', /is not installed/, 'it is open read-only for want of its theme');
await checkHelp('a project open read-only');
step('Studio Help says why a project open read-only can’t be imported into, and still opens its saved versions');
await helpSays(
  'a project open read-only',
  'Import into this project',
  'Open WordPress import',
  'This project is open read-only, so nothing can be imported into it.'
);
await followHelp(
  'History read-only',
  win.locator('.rail:not(.rail-right) [data-rail][aria-pressed="true"]'),
  'Saved versions',
  'Open Saved versions',
  'History',
  'versions'
);
await showRightPanel(win, 'styles');
await win.locator('#dock-panel-styles').getByText('This site’s theme isn’t installed', { exact: false }).waitFor();
await showRightPanel(win, 'inspect');
// Every panel shows the project as it is, with nothing of a theme to read: none stops working.
const stopped = win.getByText(/stopped working/);
for (const id of await win.locator('.rail:not(.rail-right) [data-rail]').evaluateAll((bs) => bs.map((b) => b.dataset.rail))) {
  const button = win.locator(`.rail:not(.rail-right) [data-rail="${id}"]`);
  if ((await button.getAttribute('aria-pressed')) !== 'true') await button.click();
  await win.waitForTimeout(300);
  assert.equal(await stopped.count(), 0, `the ${id} panel works`);
}
for (const id of ['inspect', 'styles']) {
  await showRightPanel(win, id);
  await win.waitForTimeout(300);
  assert.equal(await stopped.count(), 0, `the ${id} panel works`);
}
await win.screenshot({ path: join(SHOTS, 'no-themes-read-only.png') });
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await answerChoosers(app, [{ dialog: 'open', paths: [sopack] }]);
assert.equal((await win.evaluate(() => window.builder.app.installTheme())).ok, true, 'the theme is installed again');
const again = await win.evaluate((d) => window.builder.projects.open(d), dir);
assert.ok(again.ok, `the project opens again: ${JSON.stringify(again)}`);
await win.waitForSelector('.editor');
await eventually(async () => assert.equal((await snapshot())?.readOnly ?? null, null, 'it is open to edit'));

assert.deepEqual(errors, [], 'no uncaught errors in the editor');
await app.close();
step('what was looked for in Help was written nowhere: no trace, setting, log or project file has it');
const kept = readdirSync(WORK, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && !join(e.parentPath, e.name).includes('node_modules'))
  .map((e) => join(e.parentPath, e.name));
assert.ok(
  kept.some((f) => /trace-.*\.log$/.test(f)),
  'this launch was traced'
);
assert.deepEqual(
  kept.filter((f) => readFileSync(f).includes(UNMATCHED)),
  []
);
cleanup();
console.log('\nno-themes: passed');
