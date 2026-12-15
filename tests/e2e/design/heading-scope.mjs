// Design capture for headings whose level one setting chooses together (#6256): a section's Heading level, which sets
// its own heading and, one level below, the titles of its cards. Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/heading-scope.mjs
//
// Drives the real (built) app through the issue's scene, made with ordinary edits through the app's own edit seam
// (window.builder.project.apply): a Heading 1 hero, then a Services grid with no heading of its own and three titled
// cards (Piano lessons, Guitar club, Singing circle), then two Heading 2 sections. Each state is captured whole (the
// outline, the canvas and the Inspector together) in a short dark window and a taller light one, as `{state}--{theme}.png`.
// Each capture checks its state on screen after it settles and throws rather than writing a wrong image.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('heading scope capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'heading-scope');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-headings-')));
/** The two windows the issue compares: a short dark one and a taller light one. */
const WINDOWS = {
  dark: { theme: 'dark', width: 1280, height: 720 },
  light: { theme: 'light', width: 1440, height: 1000 }
};
const BOTH = ['dark', 'light'];

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
win.setDefaultTimeout(90000);
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: 1440, height: 1000 });
await win.waitForSelector('.welcome', { timeout: 180000 });
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
const frame = win.frameLocator('.frame-box iframe');
const pause = (ms) => win.waitForTimeout(ms);
const written = [];

async function setWindow(name) {
  const w = WINDOWS[name];
  await win.emulateMedia({ colorScheme: w.theme });
  await win.setViewportSize({ width: w.width, height: w.height });
  await pause(700);
}

/**
 * Capture a state in each window. `prepare` runs once the window is set (a hover, a focus, a scroll) and `check` must
 * be visible at the moment of capture. Without `prepare` the pointer rests on the canvas's empty margin.
 */
async function shot(state, check, { windows = BOTH, prepare } = {}) {
  for (const name of windows) {
    await setWindow(name);
    if (prepare) await prepare(name);
    else await win.mouse.move(WINDOWS[name].width / 2, WINDOWS[name].height - 40);
    await pause(500);
    const visible = await win
      .locator(check)
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) throw new Error(`state "${state}" (${name}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${name}.png`);
    await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
}

const snapshot = () => win.evaluate(() => window.builder.project.snapshot());
async function apply(operations, label) {
  const r = await win.evaluate(({ operations, label }) => window.builder.project.apply({ operations }, { label }), { operations, label });
  if (!r?.ok) throw new Error(`${label} failed: ${JSON.stringify(r?.error ?? r)}`);
  await pause(500);
  return r;
}
const openRail = async (name) => {
  const b = win.locator(`.rail [aria-label="${name}"]`);
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await pause(300);
};
async function outlineView() {
  await openRail('Layers');
  const toggle = win.locator('.side-panel-view:not([hidden]) button[role="tab"]:has-text("Headings")');
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await win.locator('.outline-view').waitFor();
  await pause(300);
}
const row = (words) => win.locator('.outline-list .outline-row', { has: win.locator('.outline-words', { hasText: words }) }).first();
/** Bring the Inspector's field for a property into view. */
async function revealField(prop) {
  // The pointer rests on the canvas's empty margin, off every row it would otherwise mark as pointed at.
  const vp = win.viewportSize();
  await win.mouse.move(vp.width / 2, vp.height - 40);
  const field = win.locator(`[data-field="${prop}"]`).first();
  await field.waitFor();
  await field.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await pause(300);
}

// ---- The scene ----
const sites = join(WORK, 'sites');
const created = await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Cadence Street Music', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
if (!created?.ok) throw new Error(`project creation failed: ${created?.message}`);
await win.waitForSelector('.editor', { timeout: 180000 });
await frame.locator('h1').first().waitFor({ timeout: 240000 });
await pause(1500);

let gridId;
{
  const snap = await snapshot();
  const home = Object.values(snap.state.pages).find((p) => p.route === '/') ?? Object.values(snap.state.pages)[0];
  const owner = { kind: 'page', id: home.id };
  await apply(
    home.rootIds.map((nodeId) => ({ type: 'node.remove', owner, nodeId })),
    'Clear the page'
  );
  await apply(
    [
      {
        type: 'node.insert',
        owner,
        componentId: 'hero.split',
        index: 0,
        props: {
          eyebrow: '',
          heading: 'Learn to play together',
          headingLevel: 'h1',
          lead: 'Weekly lessons at the Old Linen Hall in Portwell.',
          primaryLabel: 'See this term’s prices',
          secondaryLabel: 'Try a lesson'
        }
      }
    ],
    'Add the hero'
  );
  const card = (id, title, description) => ({
    id,
    icon: 'sparkles',
    image: { assetId: null, alt: '' },
    title,
    description,
    linkLabel: '',
    link: { type: 'none', target: '' }
  });
  const grid = await apply(
    [
      {
        type: 'node.insert',
        owner,
        componentId: 'features.grid',
        index: 1,
        props: {
          eyebrow: '',
          heading: '',
          lead: '',
          headingLevel: 'h2',
          items: [
            card('piano', 'Piano lessons', 'After school on Monday. Beginners of all ages.'),
            card('guitar', 'Guitar club', 'Bring an acoustic guitar on Thursday.'),
            card('singing', 'Singing circle', 'A Sunday group with no audition.')
          ]
        }
      }
    ],
    'Add the services grid'
  );
  gridId = grid.results?.[0]?.nodeId;
  if (!gridId) throw new Error('the services grid insert returned no node');
  for (const [i, heading] of ['Registration closes 9 January', 'Need an instrument?'].entries())
    await apply(
      [
        {
          type: 'node.insert',
          owner,
          componentId: 'content.text',
          index: 2 + i,
          props: { eyebrow: '', heading, body: [{ type: 'p', spans: [{ text: 'Lessons begin Monday 18 January.' }] }] }
        }
      ],
      `Add “${heading}”`
    );
  await pause(1500);
  await openRail('Pages');
  await win.locator('.side-panel-view:not([hidden]) [data-page]').first().click();
  await pause(1200);
  await win.keyboard.press('Escape');
  await outlineView();
}
const setGrid = async (props, label) => {
  const snap = await snapshot();
  const home = Object.values(snap.state.pages).find((p) => Object.hasOwn(p.nodes, gridId));
  const owner = { kind: 'page', id: home.id };
  await apply(
    Object.entries(props).map(([prop, value]) => ({ type: 'instance.setProp', owner, nodeId: gridId, prop, value })),
    label
  );
  await pause(800);
};

// 1. The skip as the outline flags it, nothing selected.
await shot('skip-rest', '.outline-row.warn');

// 2. The flagged card title chosen in the outline: one card selected on the page, its Inspector, and what to do.
await row('Piano lessons').click();
await pause(1200);
await shot('skip-card-chosen', '.outline-row.warn[aria-current="true"]');

// 2b. The card title's own Inspector: its level, where it comes from, and the step there, pointed at, so the page marks
// every heading that setting reaches.
await shot('skip-card-note', '.level-from', {
  prepare: async () => {
    const note = win.locator('.level-from').first();
    await note.waitFor();
    await note.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await pause(300);
    // Reach it from the Inspector's side, never across the canvas's resize handle and its tooltip.
    const box = await note.boundingBox();
    await win.mouse.move(box.x + box.width - 8, WINDOWS.light.height);
    await note.hover();
    await pause(700);
  }
});

// 3. The step from the flagged card title in the outline to its section's Heading level, with the way back.
await win.mouse.move(10, 10);
await row('Piano lessons').click();
await pause(600);
await win
  .locator('.outline-list .outline-item', { has: win.locator('.outline-words', { hasText: 'Piano lessons' }) })
  .locator('.outline-next .btn', { hasText: 'Change in Services grid' })
  .first()
  .click();
await pause(1200);
await shot('skip-section-selected', '.level-reach-back', { prepare: () => revealField('headingLevel') });

// 3b. Back, by keyboard: the card title selected again, focus on its row in the outline.
await shot('skip-back', '.outline-row[aria-current="true"]:focus-visible', {
  windows: ['dark'],
  prepare: async () => {
    await win.locator('.level-reach-back').focus();
    await win.keyboard.press('Enter');
    await pause(900);
  }
});
await win.locator('button.link-btn', { hasText: 'Services grid' }).first().click();
await pause(1000);

// 4. Heading 1 chosen for the untitled section: the three card titles become Heading 2, and the warning clears.
await setGrid({ headingLevel: 'h1' }, 'Make the services grid Heading 1');
await shot('fixed-section-selected', '.outline-view .outline-ok', { windows: ['light'], prepare: () => revealField('headingLevel') });

// 4b. The same section's empty heading field: words there would be a second Heading 1, and what to choose then.
await shot('fixed-heading-field', '[data-field="heading"] .level-reach-next', {
  windows: ['light'],
  prepare: async () => {
    const vp = win.viewportSize();
    await win.mouse.move(vp.width / 2, vp.height - 40);
    // The card the author came from stays open in the list and keeps itself in view: close it, then bring the heading
    // field and the note under it into view together.
    const open = win.locator('.list-editor-item[data-open] > .list-editor-head > button.title');
    if (await open.count()) {
      await open.first().click();
      await pause(400);
    }
    await win.mouse.move(vp.width / 2, vp.height - 40);
    const field = win.locator('[data-field="heading"]', { has: win.locator('.level-reach-next') }).first();
    await field.waitFor();
    await field.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await pause(500);
  }
});

// 5. The section given its own title at Heading 2: the cards follow at Heading 3. Guitar club chosen in the outline.
await setGrid({ heading: 'Choose an instrument', headingLevel: 'h2' }, 'Title the services grid');
await row('Guitar club').click();
await pause(1200);
await shot('titled-child-chosen', '.outline-row[aria-current="true"]');

// 6. The titled section selected, its Heading level in view.
await win.locator('button.link-btn', { hasText: 'Services grid' }).first().click();
await pause(1000);
await shot('titled-section-selected', '[data-field="headingLevel"]', { prepare: () => revealField('headingLevel') });

// 7. Keyboard: from the Headings tab into the list and down to Guitar club, selecting as it goes.
await shot('titled-keyboard', '.outline-row:focus-visible', {
  windows: ['dark'],
  prepare: async () => {
    await win.locator('.side-panel-view:not([hidden]) button[role="tab"]:has-text("Headings")').focus();
    await win.keyboard.press('Tab');
    const focusedRow = async () => win.evaluate(() => document.activeElement?.closest?.('.outline-row') !== null);
    if (!(await focusedRow())) await win.keyboard.press('Tab');
    await win.keyboard.press('Home');
    for (let i = 0; i < 3; i++) await win.keyboard.press('ArrowDown');
    await pause(600);
  }
});

await app.close();
rmSync(WORK, { recursive: true, force: true });

const count = readdirSync(OUT).filter((f) => f.endsWith('.png')).length;
console.log(`heading scope capture: ${written.length} written, ${count} PNGs in ${OUT}`);
if (errors.length) console.log('page errors:\n' + errors.join('\n'));
if (count < written.length) throw new Error('fewer PNGs on disk than captures written');
