// Make it my own on a theme other than Foundation (#6330), as its issue verifies it: a project on Broadsheet, whose own
// release says its split hero was reviewed, with Developer mode off. The hero is made the author's own from its preview
// in Components, with the change asked for, and again from the Inspector of the one placed on the page. Each new design
// keeps the hero's words, shows the change at phone and desktop widths beside the original, and records what it was made
// from; the original, its placement and the page stay as they were. A section no one reviewed says so and can't be used.
// A scripted model drives the app's real adapter and orchestrator, and the app's own preview checks what it builds.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import sharp from 'sharp';
import { Session } from '../driver/session.ts';
import { SPLIT_REBUILD } from '../unit/fixtures/rebuild-designs.ts';
import { clickPreview, copiesMade, eventually, scratch, step } from './harness.mjs';

const { WORK, SHOTS, cleanup } = scratch('make-it-my-own');
// The app as built here, with Broadsheet beside the releases committed to this checkout (fixtures/reviewed-theme.ts).
const appRoot = join(WORK, 'Broadsheet Studio');
const made = spawnSync(
  process.execPath,
  [join('node_modules', 'tsx', 'dist', 'cli.mjs'), '--tsconfig', 'tsconfig.node.json', 'tests/e2e/fixtures/reviewed-theme.ts', appRoot],
  { encoding: 'utf8', windowsHide: true, timeout: 120000 }
);
assert.equal(made.status, 0, made.error?.message ?? made.stderr);

const session = new Session({ parentDir: WORK, appRoot });
let passed = false;
let n = 0;
const ok = async (op, args, extra = {}) => {
  const reply = await session.call({ v: 1, id: `r${++n}`, op, ...(args ? { args } : {}), ...extra });
  assert.equal(
    reply.ok,
    true,
    `${op}: ${reply.ok ? '' : `${reply.error.code} ${reply.error.message} ${JSON.stringify(reply.error.details ?? {})}`}`
  );
  return reply.result;
};
/** The editor's window, never one the app opens for a run's own checks. */
const page = () => session.app.windows().find((w) => w.url().startsWith('app://editor/')) ?? session.page;
const state = () => page().evaluate(async () => (await window.builder.project.snapshot()).state);

const HERO = 'broadsheet.hero.split';
const saidIn = (name) => SPLIT_REBUILD.properties.find((p) => p.name === name).default;
const HEADING = saidIn('heading');
const designs = (st) => Object.values(st.components).filter((d) => d.owner === 'project' && d.provenance?.forkedFrom === HERO);
const preview = () => page().getByTestId('component-preview');
const rail = (name) => page().getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
/** Open a theme section's preview from its card in Components. */
async function openSection(name) {
  const panel = page().locator('.side-panel-view:not([hidden]) .components-panel');
  if (!(await panel.isVisible())) await rail('Components').click();
  const search = panel.getByRole('searchbox', { name: 'Search components' });
  await search.fill(name);
  await panel
    .locator('.cmp-card', { has: page().locator('strong', { hasText: new RegExp(`^${name}$`) }) })
    .first()
    .click();
  await preview().getByRole('heading', { name, exact: true }).waitFor();
}
/**
 * Make it my own for the section previewed (#6838), where the editor offers it as the right side stands: in the
 * Inspector's Your own version (opened, as it starts folded) while the Inspector is beside the preview, else in the
 * preview bar's Your own version menu. Whether it is held, what it says, and a way to choose it.
 */
async function rebuildOffer() {
  const own = page().locator('#dock-panel-inspect .insp-component-preview [data-section="preview-own"]');
  if (await own.isVisible()) {
    const head = own.locator('.section-head');
    if ((await head.getAttribute('aria-expanded')) === 'false') await head.click();
    const button = own.locator('[data-preview-rebuild]');
    const says = await page()
      .locator(`[id="${await button.getAttribute('aria-describedby')}"]`)
      .textContent();
    return { held: (await button.getAttribute('aria-disabled')) === 'true', says, choose: () => button.click() };
  }
  await preview().getByRole('button', { name: 'Your own version' }).click();
  const item = page().getByRole('menuitem', { name: /^Make it my own…/ });
  const offer = { held: (await item.getAttribute('aria-disabled')) === 'true', says: await item.textContent(), choose: () => item.click() };
  if (offer.held) await page().keyboard.press('Escape');
  return offer;
}
/** Ask for `change` in the dialog that is open, and wait for the run it starts to be kept. */
async function makeItMine(design, change) {
  await ok('assistant.script', {
    steps: [
      { tool: 'upsert_managed_component', args: design, status: 'Building your section' },
      { tool: 'finish', args: { message: `Built “${design.name}” from the original.` } }
    ]
  });
  const after = (await ok('assistant.observe', {})).next;
  const dialog = page().getByRole('dialog', { name: 'Make Split hero your own' });
  await dialog.getByLabel('What would you like to change?').fill(change);
  await dialog.getByRole('button', { name: 'Make it my own', exact: true }).click();
  const started = await eventually(async () => {
    const run = (await ok('assistant.observe', { after })).entries.find((e) => e.type === 'run.started');
    assert.ok(run, 'the request was sent');
    return run;
  }, 15000);
  assert.equal(started.request.text, `Make “Split hero” my own: ${change}`);
  const { run } = await ok('assistant.wait', { runId: started.runId }, { timeoutMs: 90000 });
  assert.equal(run.status, 'completed', JSON.stringify(run.result ?? run));
  const def = designs(await state()).find((d) => d.name === design.name);
  assert.ok(def, `${design.name} was kept`);
  return def;
}
/**
 * A component shown on its own at the width the editor shows, by its frame's name: its words, and where its picture is
 * from its headline.
 */
async function shownAs(name) {
  const frame = preview().frameLocator(`iframe[title="${name}, live preview"]`);
  const heading = frame.getByRole('heading', { level: 1 });
  await heading.waitFor({ timeout: 60000 });
  return heading.evaluate((h) => {
    const box = (el) => {
      const { left, top, right, bottom, width } = el.getBoundingClientRect();
      return { left, top, right, bottom, width };
    };
    const doc = h.ownerDocument;
    const picture = doc.querySelector('section figure');
    return {
      words: h.textContent.trim(),
      lead: [...doc.querySelectorAll('section p')].map((p) => p.textContent.trim()),
      heading: box(h),
      picture: box(picture),
      pixels: [...picture.querySelectorAll('img')].map((i) => (i.complete ? i.naturalWidth : 0)),
      pictureReadFirst: !!(picture.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING),
      wide: doc.documentElement.scrollWidth - doc.documentElement.clientWidth,
      width: doc.defaultView.innerWidth
    };
  });
}
async function setWidth(px) {
  const field = page().getByRole('spinbutton', { name: 'Preview width in pixels' });
  await field.fill(String(px));
  await field.press('Enter');
}
/**
 * The design beside its original at desktop and phone widths: the same words, and the picture leading only in the new
 * one. The original shows no picture until one is chosen (it closes to one column), so its own order is the markup's.
 */
async function compared(design, shot) {
  for (const [width, label] of [
    [1280, 'desktop'],
    [390, 'phone']
  ]) {
    await setWidth(width);
    await eventually(async () => {
      // Each frame named for which it is (#6838).
      const [was, now] = [await shownAs('Theme original: Split hero'), await shownAs(`Your design: ${design}`)];
      for (const s of [was, now]) {
        assert.equal(s.width, width);
        assert.equal(s.words, HEADING);
        assert.ok(s.lead.includes(saidIn('lead')), 'the whole standfirst');
        assert.ok(s.wide <= 0, `${label}: nothing runs off the side`);
      }
      assert.deepEqual([was.pictureReadFirst, now.pictureReadFirst], [false, true], 'the change asked for, in the new design alone');
      assert.ok(now.pixels.length === 1 && now.pixels[0] > 0 && now.picture.width > 0, 'its picture is loaded and shows');
      if (width === 390) assert.ok(now.picture.bottom <= now.heading.top, 'above the words on a phone');
      else assert.ok(now.picture.right <= now.heading.left, 'beside the words on a desktop');
    }, 60000);
    await page().screenshot({ path: join(SHOTS, `make-it-my-own-${shot}-${label}.png`) });
  }
  await setWidth(1280);
}

try {
  await ok('session.start', { project: { theme: 'broadsheet', starter: 'blank' } }, { timeoutMs: 180000 });
  const settings = await page().evaluate(() => window.builder.app.getSettings());
  assert.equal(settings.developerMode, false, 'Developer mode is off');

  // The picture the new designs start with.
  const photo = join(WORK, 'riverbank.png');
  await sharp({ create: { width: 900, height: 900, channels: 3, background: '#4d7a5b' } })
    .png()
    .toFile(photo);
  const imported = await page().evaluate((p) => window.builder.project.importAssets([p], 'image'), photo);
  assert.equal(imported.ok, true, imported.message);
  // Its smaller copies are written after it, and each is a change to the project.
  await copiesMade(page(), imported.assetIds);
  const withPicture = {
    ...SPLIT_REBUILD,
    properties: SPLIT_REBUILD.properties.map((p) =>
      p.name === 'image' ? { ...p, default: { assetId: imported.assetIds[0], alt: 'The river bank' } } : p
    )
  };

  step('a section of this theme no one reviewed says so, and can’t be made one’s own');
  await openSection('Centered hero');
  const held = await rebuildOffer();
  assert.equal(held.held, true);
  assert.match(held.says, /hasn’t been checked/);

  step('the reviewed hero, placed on the page from its preview');
  await openSection('Split hero');
  await preview().locator('[data-preview-insert]').click();
  const placed = await eventually(async () => {
    const st = await state();
    const home = st.pages[st.site.homePageId];
    const node = Object.values(home.nodes).find((x) => x.kind === 'instance' && x.definitionId === HERO);
    assert.ok(node, 'the hero is on Home');
    return { nodeId: node.id, pages: JSON.stringify(st.pages), original: JSON.stringify(st.components[HERO]) };
  });
  const untouched = async () => {
    const st = await state();
    assert.equal(JSON.stringify(st.pages), placed.pages, 'nothing on the pages moved');
    assert.equal(JSON.stringify(st.components[HERO]), placed.original, 'the original is as it was');
  };

  step('made the author’s own from its preview in Components');
  // Inserting returns to the page and selects the placement. The project snapshot can arrive before that
  // switch, when picking the card again would just close its preview.
  await page().getByRole('button', { name: 'More actions for Split hero' }).waitFor();
  await openSection('Split hero');
  const offer = await rebuildOffer();
  assert.equal(offer.held, false);
  await offer.choose();
  const first = await makeItMine(withPicture, 'Put the picture first');
  assert.equal(first.kind, 'managed');
  assert.deepEqual(
    { createdBy: first.provenance.createdBy, forkedFrom: first.provenance.forkedFrom },
    { createdBy: 'ai', forkedFrom: HERO }
  );
  await untouched();

  step('it keeps the hero’s words and shows the change beside the original, at desktop and phone widths');
  await page().locator('[data-compare-rebuilt]').last().click();
  await compared(SPLIT_REBUILD.name, 'components');

  step('and again from the Inspector of the hero on the page');
  await preview().getByRole('button', { name: 'Back to page' }).click();
  // Put away once focus is back on its card, before the page under it is clicked.
  await eventually(async () =>
    assert.equal(await page().evaluate(() => document.activeElement?.closest('.cmp-card')?.getAttribute('data-key') ?? null), `def:${HERO}`)
  );
  await clickPreview(page(), page().frameLocator('.frame-box iframe').getByRole('heading', { level: 1 }));
  await page().locator('.rail-right [data-rail="inspect"]').click();
  // The click picks the headline in it; Escape goes up to the section.
  await page().getByRole('button', { name: 'More actions for Heading' }).waitFor();
  await page().keyboard.press('Escape');
  await page().getByRole('button', { name: 'More actions for Split hero' }).click();
  await page()
    .getByRole('menuitem', { name: /^Make it my own…/ })
    .click();
  const again = { ...withPicture, name: 'Split hero, from the page' };
  const second = await makeItMine(again, 'Put the picture first, from the page');
  assert.equal(second.provenance.forkedFrom, HERO);
  assert.notEqual(second.id, first.id);
  await untouched();
  await page().locator('[data-compare-rebuilt]').last().click();
  await compared(again.name, 'inspector');

  step('one Undo takes the last one back, and leaves the first');
  await page().evaluate(() => window.builder.project.undo());
  await eventually(async () =>
    assert.deepEqual(
      designs(await state()).map((d) => d.id),
      [first.id]
    )
  );
  await untouched();
  assert.ok(!(await page().evaluate(() => window.builder.app.getSettings())).developerMode, 'Developer mode was never needed');
  passed = true;
  console.log('\nmake-it-my-own: passed');
} finally {
  if (!passed)
    await page()
      ?.screenshot({ path: join(SHOTS, 'make-it-my-own-failed.png') })
      .catch(() => undefined);
  await ok('session.close', { failed: !passed }).catch(() => undefined);
  if (passed) cleanup();
}
