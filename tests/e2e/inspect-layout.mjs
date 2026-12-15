// The layout inspection's readability checks against the real app (#361): a page built through operations gets
// low-contrast text in one card, overlapping boxes, text cut off by its box and a small tap target; the inspection
// the assistant runs (main process → a hidden window of its own → measuring frame → bridge → main) reports each one
// with the reference operations take, an operation given that reference fixes it, and the page inspected again reports
// nothing. Project health's Check responsive layout (#5307) measures the same page at every width only when pressed,
// never as the page is edited, and leads to the element it found at the width it was found at. The page is measured outside the editor (#4279): its windows never show or take focus, the editor's own page
// never holds a measuring frame, and closing the project closes them.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createProject, eventually, launch, scratch, step, withTimeout } from './harness.mjs';

const { WORK, cleanup } = scratch('inspect-layout');
const { app, win, errors } = await launch(WORK);
// Every window made from here on, as main makes it: the ones a page was measured in, and any time one was shown or took
// focus, however briefly (a sample of the windows now and then would miss that).
await app.evaluate(({ app: electron }) => {
  const seen = (globalThis.__layoutWindows = { measuring: [], shown: [], loads: 0 });
  electron.on('browser-window-created', (_e, w) => {
    const id = w.id;
    w.webContents.on('did-navigate', (_e, url) => {
      if (!url.endsWith('/measure.html')) return;
      // Every page load measured, a window kept between checks included.
      seen.loads++;
      if (!seen.measuring.includes(id)) seen.measuring.push(id);
    });
    w.on('show', () => seen.shown.push(['show', id]));
    w.on('focus', () => seen.shown.push(['focus', id]));
  });
});
/** The windows pages were measured in so far, and every show or focus of any window made since launch. */
const layoutWindows = () => app.evaluate(() => globalThis.__layoutWindows);
await createProject(win, { name: 'Readable Rooms', parentDir: join(WORK, 'sites'), starter: 'blank', sampleImages: false });

const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
const apply = (operations, label) =>
  win.evaluate(
    async ([operations, label]) => {
      const r = await window.builder.project.apply({ operations, label });
      if (!r.ok) throw new Error(`${label}: ${r.error?.message}`);
      return r.results;
    },
    [operations, label]
  );
const READABILITY = ['low-contrast', 'overlap', 'clipped-text', 'small-tap-target', 'contrast-unverified'];
/** The page measured at phone width, as inspect_layout measures it; the preview is given time to catch up first. */
const inspect = async () => {
  const report = await withTimeout(
    win.evaluate(([id]) => window.builderTest.inspectLayout(id, 390), [pageId]),
    90000,
    'Layout inspection'
  );
  assert.ok(report && !report.error, `the inspection ran: ${JSON.stringify(report)}`);
  return report;
};
/** Inspect until `check` holds: the preview rebuilds after each change in its own time. */
const inspectUntil = async (check, what) => {
  let last;
  for (let i = 0; i < 8; i++) {
    last = await inspect();
    try {
      check(last);
      return last;
    } catch {
      await new Promise((r) => setTimeout(r, 750));
    }
  }
  check(last);
  throw new Error(`${what}: ${JSON.stringify(last)}`);
};
const findings = (report) => report.issues.filter((i) => READABILITY.includes(i.kind));
/** The windows measuring a page right now: whether each is shown, can take focus, or has it. */
const measuringWindows = () =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((w) => w.webContents.getURL().endsWith('/measure.html'))
      .map((w) => ({ id: w.id, visible: w.isVisible(), focusable: w.isFocusable(), focused: w.isFocused() }))
  );
const measuringFramesInEditor = () => win.evaluate(() => document.querySelectorAll('iframe[name^="so-measure-"]').length);
/**
 * What was seen while `work` ran: the most measuring frames in the editor's page at once, each measuring window, and
 * the most of them measuring at once.
 */
async function watchMeasuring(work) {
  const seen = new Map();
  let frames = 0;
  let together = 0;
  let done = false;
  const watching = (async () => {
    while (!done) {
      frames = Math.max(frames, await measuringFramesInEditor());
      const now = await measuringWindows();
      together = Math.max(together, now.length);
      for (const w of now) seen.set(w.id, w);
      await new Promise((r) => setTimeout(r, 50));
    }
  })();
  try {
    const result = await work();
    return { result, frames, together: () => together, windows: () => [...seen.values()] };
  } finally {
    done = true;
    await watching;
  }
}
const summary = (report) => JSON.stringify({ checks: report.checks, findings: findings(report) }, null, 1);

const pageId = (await snapshot()).site.homePageId;
const owner = { kind: 'page', id: pageId };

try {
  step('a page with a card grid, a grid of panels, a short story box and a button');
  const [{ nodeId: section }] = await apply([{ type: 'node.insert', owner, componentId: 'layout.section' }], 'Insert section');
  const [{ nodeId: stack }] = await apply(
    [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'stack' }],
    'Insert stack'
  );
  await apply([{ type: 'node.insert', owner, parentId: stack, primitive: 'heading', text: 'Readable rooms' }], 'Insert heading');
  const [{ nodeId: storyBox }] = await apply([{ type: 'node.insert', owner, parentId: stack, primitive: 'container' }], 'Insert story box');
  await apply(
    [
      {
        type: 'node.insert',
        owner,
        parentId: storyBox,
        primitive: 'paragraph',
        text: 'Every room starts with a walk through it at different times of day, so the plan follows the light and the way the household really lives, from breakfast to the last lamp at night.'
      }
    ],
    'Insert story'
  );
  const [{ nodeId: panels }] = await apply([{ type: 'node.insert', owner, parentId: stack, primitive: 'grid' }], 'Insert panel grid');
  const [{ nodeId: wide }] = await apply([{ type: 'node.insert', owner, parentId: panels, primitive: 'container' }], 'Insert wide panel');
  await apply([{ type: 'node.insert', owner, parentId: wide, primitive: 'paragraph', text: 'Wide panel' }], 'Insert wide text');
  const [{ nodeId: next }] = await apply([{ type: 'node.insert', owner, parentId: panels, primitive: 'container' }], 'Insert next panel');
  await apply([{ type: 'node.insert', owner, parentId: next, primitive: 'paragraph', text: 'Next panel' }], 'Insert next text');
  const [{ nodeId: button }] = await apply(
    [{ type: 'node.insert', owner, parentId: stack, primitive: 'button', text: 'Go' }],
    'Insert button'
  );
  // A button with nowhere to go is shown only while editing: visitors (and the inspection) never see it.
  await apply(
    [{ type: 'node.setContent', owner, nodeId: button, field: 'link', value: { type: 'page', target: pageId } }],
    'Link the button'
  );
  const [{ nodeId: grid }] = await apply(
    [{ type: 'node.insert', owner, parentId: stack, componentId: 'features.grid' }],
    'Insert features'
  );
  const cards = (await snapshot()).pages[pageId].nodes[grid].props.items;
  assert.ok(cards?.length >= 2, 'the features grid has cards');
  const card = cards[1].id;

  // The current Foundation shell gives its links full tap targets, so it should start clean too.
  // Measured in hidden windows of the app's own, never in the editor's page: watched while it is measured.
  const watched = await watchMeasuring(() =>
    inspectUntil((r) => assert.ok(r.checks, 'the report counts the readability checks'), 'with the shell')
  );
  const withShell = watched.result;
  assert.deepEqual(findings(withShell), [], `the shared shell starts readable:\n${summary(withShell)}`);
  assert.equal(watched.frames, 0, 'no measuring frame in the editor’s page');
  const measured = watched.windows();
  assert.ok(measured.length >= 1, 'the page was measured in a window of its own');
  for (const w of measured) assert.deepEqual([w.visible, w.focusable, w.focused], [false, false, false], 'never shown or focused');
  // Four checks at once, at the assistant's three widths: measured side by side, at most three at a time, each at its own
  // width.
  const widths = [390, 834, 1280, 390];
  const parallel = await watchMeasuring(() =>
    Promise.all(widths.map((w) => win.evaluate(([id, w]) => window.builderTest.inspectLayout(id, w), [pageId, w])))
  );
  parallel.result.forEach((r, i) => {
    assert.ok(r && !r.error, `each check ran: ${JSON.stringify(r)}`);
    assert.equal(r.viewportWidth, widths[i], `check ${i} measured at its own width`);
  });
  assert.ok(parallel.together() >= 2, `the checks were measured side by side: ${parallel.together()}`);
  const madeSoFar = (await layoutWindows()).measuring;
  assert.ok(madeSoFar.length >= 2 && madeSoFar.length <= 3, `at most three windows, kept between checks: ${JSON.stringify(madeSoFar)}`);

  step('without the shell, the page itself starts readable');
  await apply([{ type: 'page.update', pageId, showHeader: false, showFooter: false }], 'Hide the shell');
  const baseline = await inspectUntil((r) => assert.deepEqual(findings(r), []), 'the page without its shell is clean');
  for (const [name, c] of Object.entries(baseline.checks))
    assert.deepEqual([c.failed, c.unverified, c.incomplete], [0, 0, undefined], `${name} starts clean:\n${summary(baseline)}`);
  assert.ok(
    baseline.checks.contrast.checked > 3 && baseline.checks.tapTargets.checked >= 1,
    `the checks measured the page:\n${summary(baseline)}`
  );
  const ours = findings;

  step('each defect is reported on the element to change');
  const style = (nodeId, property, value, extra = {}) => ({
    type: 'node.setStyle',
    owner,
    nodeId,
    scope: 'phone',
    property,
    value,
    ...extra
  });
  await apply(
    [
      style(grid, 'color', '#d9d9d9', { partId: 'cardTitle', itemId: card }),
      style(storyBox, 'height', '48px'),
      style(storyBox, 'overflow', 'hidden'),
      style(panels, 'layout', 'grid'),
      style(panels, 'columns', 2),
      style(wide, 'width', '320px'),
      style(button, 'height', '28px'),
      style(button, 'minHeight', '0px')
    ],
    'Break the page'
  );
  const broken = await inspectUntil(
    (r) =>
      assert.deepEqual(
        ours(r)
          .map((i) => i.kind)
          .sort(),
        ['clipped-text', 'low-contrast', 'overlap', 'small-tap-target']
      ),
    'every defect reported'
  );
  const one = (kind) => ours(broken).find((i) => i.kind === kind);
  // The second card's title, as node.setStyle addresses it: the placement, its part and that one card.
  assert.deepEqual(one('low-contrast').ref, { owner, nodeId: grid, partId: 'cardTitle', itemId: card }, summary(broken));
  assert.ok(one('low-contrast').ratio < 4.5);
  assert.deepEqual(one('clipped-text').ref, { owner, nodeId: storyBox }, summary(broken));
  assert.deepEqual(
    [one('overlap').ref, one('overlap').with.ref],
    [
      { owner, nodeId: wide },
      { owner, nodeId: next }
    ],
    summary(broken)
  );
  assert.deepEqual(one('small-tap-target').ref, { owner, nodeId: button }, summary(broken));
  assert.deepEqual(
    Object.fromEntries(Object.entries(broken.checks).map(([k, c]) => [k, c.failed])),
    { contrast: 1, overlaps: 1, clippedText: 1, tapTargets: 1 },
    summary(broken)
  );

  step('Project health measures the page at every width only when asked, and shows the element found (#5307)');
  await win.locator('.status-bar button.problems').click();
  const health = win.getByRole('dialog', { name: 'Project health' });
  await health.waitFor();
  const responsive = health.getByTestId('health-responsive');
  await responsive.waitFor();
  // Open, and the page edited meanwhile: nothing is measured.
  const loadsBefore = (await layoutWindows()).loads;
  await apply([{ type: 'node.rename', owner, nodeId: storyBox, name: 'Story box' }], 'Name the story box');
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal((await layoutWindows()).loads, loadsBefore, 'opening Project health and editing measure nothing');
  assert.equal(await responsive.locator('select').inputValue(), pageId, 'the page on the canvas is the one checked');
  await responsive.getByRole('button', { name: 'Check responsive layout' }).click();
  const leads = () => responsive.locator('.health-row strong').allTextContents();
  await eventually(
    async () => assert.ok((await leads()).includes('Too small to tap'), `the check listed its findings: ${JSON.stringify(await leads())}`),
    120000,
    250
  );
  for (const lead of ['Text is cut off', 'Overlaps another element', 'Text too close to its background'])
    assert.ok((await leads()).includes(lead), `the check found “${lead}”: ${JSON.stringify(await leads())}`);
  // Three widths measured, in the same hidden windows.
  assert.ok((await layoutWindows()).loads >= loadsBefore + 3, 'the page was measured at phone, tablet and desktop widths');
  const tapRow = responsive.locator('.health-row').filter({ has: win.locator('strong', { hasText: 'Too small to tap' }) });
  // The button's height was set for phones alone: found at phone width only.
  assert.match(await tapRow.locator('.health-hint').textContent(), /^At phone width: /);
  await tapRow.getByRole('button', { name: 'Show on page' }).click();
  await health.waitFor({ state: 'detached' });
  await eventually(async () =>
    assert.equal(
      JSON.parse((await win.locator('.canvas').getAttribute('data-selected-ref')) ?? 'null')?.nodeId,
      button,
      'the small button is selected'
    )
  );
  // At the width it was found at.
  await eventually(async () =>
    assert.equal(await win.getByLabel('Preview width in pixels').inputValue(), '390', 'the canvas is at phone width')
  );

  step('Project health measures one entry at its own address, a draft too, and shows its element on that entry (#6369)');
  const long = 'Supercalifragilisticexpialidociousantidisestablishmentarianismfloccinaucinihilipilification';
  await apply(
    [
      {
        type: 'collection.create',
        collectionId: 'journal',
        name: 'Journal',
        kind: 'editorial',
        singularName: 'Post',
        route: '/journal/',
        taxonomies: { categories: { label: 'Categories', terms: { colour: { label: 'Colour' } } }, tags: { label: 'Tags', terms: {} } }
      },
      {
        type: 'entry.create',
        collectionId: 'journal',
        entryId: 'en_short',
        terms: { categories: ['colour'] },
        title: 'Short',
        slug: 'short',
        publishedAt: '2026-01-02',
        draft: false
      },
      { type: 'entry.create', collectionId: 'journal', entryId: 'en_long', title: 'Long', slug: 'long' }
    ],
    'Add a journal'
  );
  const archivePath = '/journal/category/colour/';
  const archive = await withTimeout(
    win.evaluate((route) => window.builderTest.inspectLayout(route, 390), archivePath),
    90000,
    'Journal category inspection'
  );
  assert.ok(archive && !archive.error, `the category archive was measured: ${JSON.stringify(archive)}`);
  assert.equal(archive.path, archivePath);
  const template = { kind: 'template', id: 'journal' };
  const [{ nodeId: band }] = await apply([{ type: 'node.insert', owner: template, primitive: 'container' }], 'Insert band');
  // The entry's own title, on one line: past the edge of a phone for the long one alone.
  const [{ nodeId: line }] = await apply(
    [{ type: 'node.insert', owner: template, parentId: band, primitive: 'paragraph', text: 'Title' }],
    'Insert title line'
  );
  await apply(
    [
      { type: 'node.setBinding', owner: template, nodeId: line, field: 'text', binding: { $entry: 'title' } },
      { type: 'node.setStyle', owner: template, nodeId: line, scope: 'base', property: 'whiteSpace', value: 'nowrap' },
      { type: 'entry.update', collectionId: 'journal', entryId: 'en_long', title: long }
    ],
    'Bind the title'
  );
  await win.locator('.status-bar button.problems').click();
  await responsive.waitFor();
  const checkEntry = async (id, name) => {
    await responsive.locator('select').selectOption(id);
    await responsive.getByRole('button', { name: /^Check (responsive layout|again)$/ }).click();
    await eventually(
      async () => assert.ok((await responsive.locator('.health-note').allTextContents()).some((t) => t.includes(`Checked the “${name}`))),
      120000,
      250
    );
    const rows = await responsive.locator('.health-row').allTextContents();
    assert.ok(!rows.some((t) => t.startsWith('Couldn’t')), `${id} was measured at every width: ${JSON.stringify(rows)}`);
    return rows;
  };
  const short = await checkEntry('en_short', 'Short');
  assert.ok(!short.some((t) => t.includes('Supercali')), `the short entry is its own page: ${JSON.stringify(short)}`);
  const lengthy = await checkEntry('en_long', 'Supercali');
  assert.ok(
    lengthy.some((t) => t.includes('Supercali')),
    `the long title is found: ${JSON.stringify(lengthy)}`
  );
  await responsive.locator('.health-row', { hasText: 'Supercali' }).getByRole('button', { name: 'Show on page' }).first().click();
  await health.waitFor({ state: 'detached' });
  await eventually(async () =>
    assert.deepEqual(
      JSON.parse((await win.locator('.canvas').getAttribute('data-selected-ref')) ?? 'null')?.owner,
      template,
      'the element is selected in the layout'
    )
  );
  assert.equal(await win.getByLabel('Preview width in pixels').inputValue(), '390', 'at phone width');

  step('fixed through the references it gave, the page reports nothing again');
  const fix = (f, property) => ({
    type: 'node.setStyle',
    owner: f.ref.owner,
    nodeId: f.ref.nodeId,
    ...(f.ref.partId ? { partId: f.ref.partId } : {}),
    ...(f.ref.itemId ? { itemId: f.ref.itemId } : {}),
    scope: 'phone',
    property,
    value: null
  });
  await apply(
    [
      fix(one('low-contrast'), 'color'),
      fix(one('clipped-text'), 'height'),
      fix(one('clipped-text'), 'overflow'),
      fix(one('overlap'), 'width'),
      fix(one('small-tap-target'), 'height'),
      fix(one('small-tap-target'), 'minHeight')
    ],
    'Fix the page'
  );
  const fixed = await inspectUntil((r) => assert.deepEqual(findings(r), []), 'the fixed page is clean');
  for (const [name, c] of Object.entries(fixed.checks))
    assert.deepEqual([c.failed, c.unverified, c.incomplete], [0, 0, undefined], `${name} is clean again:\n${summary(fixed)}`);

  assert.deepEqual(errors, [], 'no page errors');

  step('closing the project while a check runs closes every window its pages were measured in');
  const alive = (ids) => app.evaluate(({ BrowserWindow }, ids) => ids.filter((id) => BrowserWindow.fromId(id)), ids);
  assert.ok((await alive((await layoutWindows()).measuring)).length >= 1, 'a window is kept for the next check while the project is open');
  const underWay = win.evaluate(([id]) => window.builderTest.inspectLayout(id, 1280), [pageId]).catch((e) => ({ thrown: String(e) }));
  await eventually(async () => assert.ok((await measuringWindows()).length >= 1, 'a check is measuring'), 20000, 50);
  await win.evaluate(() => window.builder.projects.close());
  const cut = await underWay;
  assert.deepEqual(cut, { error: 'The page could not be measured: the check was stopped.' }, 'the check under way was called off');
  const all = await layoutWindows();
  assert.deepEqual(await alive(all.measuring), [], `no measuring window left after the project closed: ${JSON.stringify(all.measuring)}`);
  // None of them was ever shown or focused, from the moment it was made.
  assert.deepEqual(
    all.shown.filter(([, id]) => all.measuring.includes(id)),
    [],
    'no measuring window was ever shown or focused'
  );
} finally {
  await app.close();
}
// Only once the app has closed: it writes to its folder until then.
cleanup();
console.log('\ninspect-layout: all checks passed');
