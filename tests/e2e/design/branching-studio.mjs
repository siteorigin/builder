// Design capture for branching web design (#5180): design direction cards in a reply, per-reply Fork from here, the
// branch tree switcher, a fork's lineage line, @conversation chips, and Design Variations beside the open chat (its
// toolbar, the Baseline, On canvas, a branch still being tried, Use this design and Choose changes). Opt-in only, never
// part of `npm run test:e2e`, and it never calls a provider: a scripted model drives the app's real adapter and
// orchestrator, and a branch's request is held at a gate to show it at work.
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/branching-studio.mjs
//
// Every state is checked on screen before it is written and throws rather than write an image of anything else. Files
// are `{state}--{size}-{theme}.png`, size `compact` (1280×800) or `spacious` (1600×960); chat states are cropped to
// the chat column with the window's height, stage states are the whole window.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Session } from '../../driver/session.ts';
import { eventually, scratch } from '../harness.mjs';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('branching studio capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'branching-studio');
mkdirSync(OUT, { recursive: true });
const SIZES = { compact: { width: 1280, height: 800 }, spacious: { width: 1600, height: 960 } };

const { WORK, cleanup } = scratch('design-branching');
const session = new Session({ parentDir: WORK, viewport: SIZES.compact });
let passed = false;
let n = 0;
const written = [];

const call = (op, args, extra = {}) => session.call({ v: 1, id: `r${++n}`, op, ...(args ? { args } : {}), ...extra });
const ok = async (op, args, extra) => {
  const reply = await call(op, args, extra);
  assert.equal(reply.ok, true, `${op}: ${reply.ok ? '' : `${reply.error.code} ${reply.error.message}`}`);
  return reply.result;
};
let latest = 0;
const observe = async (args = {}) => {
  const r = await ok('assistant.observe', args);
  latest = Math.max(latest, r.next);
  return r;
};
const mark = async () => (await observe({ after: latest })).next;
const wait = (runId) => ok('assistant.wait', { runId }, { timeoutMs: 60000 });
const script = (steps) => ok('assistant.script', { steps });
const release = (gate) => ok('assistant.release', { gate });
/** Runs started after cursor `after`, for `count` of them. */
const started = (after, count = 1) =>
  eventually(async () => {
    const s = (await observe({ after })).entries.filter((e) => e.type === 'run.started');
    assert.ok(s.length >= count, `${count} runs started`);
    return s;
  }, 30000);

const page = () => session.app.windows().find((w) => w.url().startsWith('app://editor/')) ?? session.page;
const pause = (ms) => page().waitForTimeout(ms);
const message = () => page().getByRole('textbox', { name: 'Message', exact: true });
async function send(text) {
  await message().fill(text);
  const at = await mark();
  await message().press('Enter');
  return (await started(at)).find((e) => e.request.text === text) ?? (await started(at))[0];
}
async function wholeSite() {
  await page().locator('.composer .scope-chip').click();
  await page()
    .getByRole('menuitemradio', { name: /^Whole site/ })
    .click();
  await eventually(async () => assert.match(await page().locator('.composer .scope-chip').getAttribute('aria-label'), /Whole site/));
}
const stage = () => page().getByTestId('design-variations');

/** The chat column, the window's full height, with a margin of what is beside it. */
async function chatClip() {
  const b = await page().locator('#editor-ai').boundingBox();
  const size = page().viewportSize();
  const x = Math.max(0, Math.floor(b.x - 16));
  return { x, y: 0, width: Math.min(size.width - x, Math.ceil(b.width + 16)), height: size.height };
}

/**
 * Capture `state` at each size and theme; `check` must be visible at the moment of capture. `chat` crops to the chat
 * column. `hover` keeps the pointer where it is; otherwise it is moved off to the canvas's corner.
 */
async function shot(state, check, { sizes = ['compact'], themes = ['light', 'dark'], chat = false, hover = false } = {}) {
  for (const size of sizes) {
    await page().setViewportSize(SIZES[size]);
    for (const theme of themes) {
      await page().emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      if (!hover) await page().mouse.move(SIZES[size].width / 2, SIZES[size].height - 4);
      await pause(450);
      const target = typeof check === 'string' ? page().locator(check).first() : check;
      if (!(await target.isVisible().catch(() => false)))
        throw new Error(`"${state}" (${size} ${theme}): ${check} is not on screen; refusing to write`);
      const path = join(OUT, `${state}--${size}-${theme}.png`);
      await page().screenshot({ path, ...(chat ? { clip: await chatClip() } : {}) });
      written.push(path);
      console.log('wrote', path);
    }
  }
  await page().setViewportSize(SIZES.compact);
  await page().emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await pause(200);
}

const DIRECTIONS = [
  {
    title: 'Coastal Calm',
    rationale: 'Soft sea greens and generous white space suit a studio known for light-filled homes by the water.',
    palette: [
      { color: '#0f766e', name: 'Sea glass' },
      { color: '#e6f2ef', name: 'Foam' },
      { color: '#1f2a37', name: 'Ink' },
      { color: '#d9b26f', name: 'Sand' }
    ],
    headingFont: 'Fraunces',
    bodyFont: 'Inter',
    emphasis: 'A full-bleed photo hero, then a calm two-column project gallery'
  },
  {
    title: 'Bold Concrete',
    rationale: 'Confident type and a single warm accent for a practice that leads with large civic work.',
    palette: [
      { color: '#e8590c', name: 'Signal' },
      { color: '#111111', name: 'Charcoal' },
      { color: '#f4f1ec', name: 'Paper' }
    ],
    headingFont: 'Archivo Black',
    bodyFont: 'IBM Plex Sans',
    emphasis: 'Oversized headings, a numbered services list and a dense case-study grid'
  },
  {
    title: 'Heritage Plum',
    rationale: 'A quieter, editorial look for restoration clients who value craft and history.',
    palette: [
      { color: '#7e22ce', name: 'Plum' },
      { color: '#faf5ff', name: 'Mist' },
      { color: '#3b2f2f', name: 'Walnut' },
      { color: '#c4a484', name: 'Oak' },
      { color: '#e7e5e4', name: 'Stone' }
    ],
    headingFont: 'Cormorant Garamond',
    bodyFont: 'Source Serif 4',
    emphasis: 'Long-form story sections with pull quotes and a timeline of restorations'
  }
];
const brand = (brandColor, gate) => ({
  tool: 'update_site_brand',
  args: { brandColor },
  status: 'Changing the brand colour',
  ...(gate ? { gate } : {})
});
const finish = (message) => ({ tool: 'finish', args: { message } });

try {
  const project = (await session.start({ fixture: 'business-v1' })).session.project;
  // Appearance follows the system, as most authors run it, so each capture's emulated scheme is the app's.
  await page().evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
  await page().locator('.rail-right [data-rail="ai"]').click();
  await page().emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await wholeSite();

  // ---- A first change, then directions to choose between ----
  await script([brand('#334155'), finish('The brand colour is slate now.')]);
  const first = await send('Make the brand colour a calm slate');
  assert.equal((await wait(first.runId)).run.status, 'completed');
  const rootId = first.conversationId;
  // A scripted model answers in the constrained format, whose runs are never offered propose_design_directions; the
  // cards are put on its reply as that tool would have, in the conversation's own file, and read back by opening it.
  await script([finish('Here are three directions for the studio. Branch any of them to try it on a copy of the site.')]);
  const ask = await send('Give me three visual directions for this architecture studio');
  await wait(ask.runId);
  const file = join(project, '.siteorigin', 'sessions', 'chat', `${rootId}.json`);
  const saved = () => JSON.parse(readFileSync(file, 'utf8'));
  await eventually(() => assert.ok(saved().messages.some((m) => m.runId === ask.runId && m.role === 'assistant' && m.result)), 15000);
  await page().locator('.chat-switcher').click();
  await page().locator('.branch-switcher .branch-action', { hasText: 'New conversation' }).first().click();
  await eventually(async () => assert.equal(await page().locator('.turn-fork').count(), 0));
  await pause(500);
  const c = saved();
  const reply = c.messages.findLast((m) => m.runId === ask.runId && m.role === 'assistant');
  reply.result.directions = DIRECTIONS.map((d, i) => ({ id: `dd_capture${i + 1}`, ...d }));
  writeFileSync(file, JSON.stringify(c));
  await page().locator('.chat-switcher').click();
  await page().locator('.branch-switcher [role="treeitem"]', { hasText: 'calm slate' }).first().click();
  await page().locator('.directions .direction').nth(2).waitFor();
  await page().locator('.directions').scrollIntoViewIfNeeded();
  await shot('directions', '.directions', { chat: true, sizes: ['compact', 'spacious'] });

  // A reply's foot under the pointer: Fork from here.
  const lastTurn = page().locator('.turn-fork').last();
  await lastTurn.scrollIntoViewIfNeeded();
  await lastTurn.hover();
  await shot('fork-hover', '.turn-fork', { chat: true, hover: true, themes: ['light'] });
  // Keyboard focus on a card's Branch variation.
  await page().locator('.direction-branch').first().focus();
  await page().keyboard.press('Shift+Tab');
  await page().keyboard.press('Tab');
  await shot('directions-focus', '.direction-branch:focus-visible', { chat: true, hover: false, themes: ['light', 'dark'] });

  // ---- One direction branched alone, and tried to the end ----
  await script([brand('#0f766e'), finish('Coastal Calm is on this branch now: sea glass and foam.')]);
  let at = await mark();
  await page().locator('.direction-branch').first().click();
  const coastalRun = (await started(at))[0];
  assert.equal((await wait(coastalRun.runId)).run.status, 'completed');
  await page().locator('.direction-branch[data-branch]').first().waitFor({ timeout: 15000 });

  // ---- Compare all directions: the other two tried at once, held at work ----
  // A family's requests run one at a time (#5169): Bold Concrete's is held at work, Heritage Plum's waits its turn, so
  // their steps are scripted in that order.
  await script([brand('#e8590c', 'bold'), finish('Bold Concrete is on.'), brand('#7e22ce'), finish('Heritage Plum is on.')]);
  at = await mark();
  await page().locator('.direction-compare').click();
  await started(at, 2);
  await eventually(
    async () => assert.equal(await page().locator('.direction-branch[aria-busy="true"], .direction-branch[data-branch]').count(), 3),
    15000
  );
  await shot('directions-branching', '.directions', { chat: true, themes: ['light'] });
  await stage().waitFor({ timeout: 30000 });
  await eventually(async () => assert.ok((await stage().locator('.variations-card').count()) >= 3), 30000);
  await eventually(async () => assert.ok((await stage().locator('.variations-card[data-state="ready"]').count()) >= 3), 90000);
  await shot('stage-working', '[data-testid="design-variations"]');
  // The switcher while two branches work.
  await page().locator('.chat-switcher').click();
  await page().locator('.branch-switcher').waitFor();
  await shot('switcher-working', '.branch-switcher', { themes: ['light'] });
  await page().keyboard.press('Escape');
  await release('bold');
  const runs = (await observe({ after: at })).entries.filter((e) => e.type === 'run.started');
  for (const r of runs) await wait(r.runId);
  await pause(2500);
  await eventually(async () => assert.equal(await stage().locator('.variations-card[data-state="ready"]').count(), 4), 90000);
  // Settled: no card still being made, or updating to what its branch's request made.
  await eventually(async () => assert.equal(await stage().locator('.variations-card[data-run]').count(), 0), 30000);

  // ---- The stage, settled ----
  await shot('stage', '[data-testid="design-variations"]', { sizes: ['compact', 'spacious'] });
  // With the left drawer put away.
  const leftOpen = page().locator('.rail [data-rail][aria-pressed="true"]').first();
  const hadDrawer = (await leftOpen.count()) > 0;
  if (hadDrawer) {
    await leftOpen.click();
    await pause(400);
    await shot('stage-no-drawer', '[data-testid="design-variations"]', { themes: ['light'], sizes: ['compact', 'spacious'] });
    await page().locator('.rail [data-rail="layers"]').click();
    await pause(400);
  }
  // The Baseline beside the branches.
  await stage().locator('[data-variations-baseline]').check();
  await eventually(async () => assert.ok((await stage().locator('.variations-card[data-state="ready"]').count()) >= 5), 90000);
  // Pinned first and on screen: its card's left edge inside the stage, not scrolled or centred off it.
  const pinned = await stage().evaluate((el) => {
    const row = el.querySelector('.variations-row').getBoundingClientRect();
    const card = el.querySelector('.variations-card').getBoundingClientRect();
    const bar = el.querySelector('.variations-zoom').getBoundingClientRect();
    // No card's action under the zoom bar floating over the stage's foot.
    const covered = [...el.querySelectorAll('.variations-card-actions button')].filter((b) => {
      const r = b.getBoundingClientRect();
      return r.bottom > bar.top && r.top < bar.bottom && r.right > bar.left && r.left < bar.right && r.bottom <= row.bottom;
    }).length;
    return {
      inside: card.left >= row.left && card.right <= row.right && !covered,
      covered,
      text: el.querySelector('.variations-card-head').textContent
    };
  });
  if (!pinned.inside || !/Baseline/.test(pinned.text)) throw new Error(`Baseline is not first and on screen: ${JSON.stringify(pinned)}`);
  await shot('stage-baseline', '[data-testid="design-variations"]', { themes: ['light'] });
  await stage().locator('[data-variations-baseline]').uncheck();
  await pause(300);
  // Keyboard focus in the toolbar.
  await stage().getByRole('radio', { name: 'Phone' }).click();
  await pause(600);
  await stage().getByRole('radio', { name: 'Phone' }).focus();
  await page().keyboard.press('ArrowRight');
  await page().keyboard.press('ArrowLeft');
  await shot('stage-phone-focus', '[data-testid="design-variations"]', { themes: ['light', 'dark'] });
  await stage().getByRole('radio', { name: 'Desktop' }).click();
  await pause(600);

  // ---- Use this design, and Choose changes ----
  const offCanvas = stage().locator('.variations-card:not(.on-canvas) [data-variations-adopt]:not([aria-disabled])').first();
  await offCanvas.click();
  await page().getByRole('menu').waitFor();
  await shot('stage-adopt-menu', '[role="menu"]', { hover: true, themes: ['light'] });
  await page()
    .getByRole('menu')
    .getByRole('menuitem', { name: /Choose changes/ })
    .click();
  const dialog = page().getByRole('dialog', { name: /^Choose changes from/ });
  await dialog.waitFor();
  await shot('choose-changes', dialog);
  await dialog.getByRole('checkbox', { name: 'All colors' }).check();
  await shot('choose-changes-picked', dialog, { themes: ['light'] });
  await page().keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  // ---- The branch tree, settled ----
  await page().locator('.chat-switcher').click();
  await page().locator('.branch-switcher').waitFor();
  await shot('switcher', '.branch-switcher');
  await page().keyboard.press('Escape');

  // ---- A branch open in the chat: its lineage line ----
  await page().locator('.direction-branch[data-branch]').first().click();
  await page().locator('.chat-lineage').waitFor({ timeout: 15000 });
  await shot('lineage', '.chat-lineage', { chat: true });

  // ---- @conversation: the menu, then a chip in the message ----
  await message().click();
  await message().pressSequentially('Combine the palette of @');
  await page().locator('.mention-menu').waitFor();
  await message().pressSequentially('Bold');
  await pause(300);
  await shot('mention-menu', '.mention-menu', { chat: true, hover: true, themes: ['light', 'dark'] });
  await page().keyboard.press('Enter');
  await message().pressSequentially(' with this layout');
  await pause(300);
  await shot('mention-chip', '#editor-ai .composer', { chat: true, themes: ['light', 'dark'] });

  // ---- Closed, the canvas back ----
  await page().keyboard.press('Escape');
  assert.deepEqual(session.pageErrors, [], 'no page errors');
  const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
  for (const path of written) if (!files.includes(path.slice(OUT.length + 1))) throw new Error(`missing ${path}`);
  console.log(`branching studio capture: ${written.length} images in ${OUT}`);
  passed = true;
} finally {
  const closed = await session.close({ failed: !passed }).catch((e) => e);
  if (!passed && closed) console.log('session closed:', JSON.stringify(closed));
  if (passed) cleanup();
}
