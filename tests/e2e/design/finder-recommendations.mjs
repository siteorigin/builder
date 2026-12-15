// Design capture for the designs the Welcome screen's AI finder recommends (#5340): an answer's cards as the carousel
// shows them at rest, moved on to the last, pointed at, with the keyboard on a later card's Start, a single
// recommendation, a long reason, in both appearances, at a laptop's size, a large monitor's and the window's smallest
// (where the finder lies over the pane). Opt-in only, never part of `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/finder-recommendations.mjs
//
// Offline: the catalogue is the signed gallery fixture (tests/e2e/fixtures/gallery-catalogue.ts) beside the installed
// Foundation, and the finder's model a local OpenAI-compatible server in this process, scripted reply by reply.
// `DESIGN_RECS` caps how many designs the answer recommends (4 by default). Writes `{state}--{theme}.png`; each
// capture checks its state on screen after its pictures are drawn and throws rather than writing a wrong image.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch, scratch } from '../harness.mjs';
import { MockOpenAIServer, textReply, toolCallReply } from '../../unit/mock-openai-server.ts';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('finder recommendations capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'finder-recommendations');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-finder-recommendations');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1440, height: 900 };
const LARGE = { width: 1920, height: 1080 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.
const RECS = Number(process.env.DESIGN_RECS ?? 4);
const written = [];

const made = spawnSync(
  process.execPath,
  [
    join('node_modules', 'tsx', 'dist', 'cli.mjs'),
    '--tsconfig',
    'tsconfig.node.json',
    'tests/e2e/fixtures/gallery-catalogue.ts',
    join(WORK, 'catalogue')
  ],
  { encoding: 'utf8', timeout: 120000 }
);
assert.equal(made.status, 0, `the catalogue is written: ${made.error?.message ?? made.stderr}`);

const BLOG = [
  {
    themeId: 'quill',
    kitId: 'magazine',
    rationale: 'A magazine front page puts your newest essay first, with topics and older posts close behind.'
  },
  {
    themeId: 'foundation',
    kitId: 'journal',
    rationale: 'A quieter, notebook-style blog for your own notes and longer essays on AI.'
  },
  {
    themeId: 'quill',
    kitId: 'newsletter',
    rationale: 'Built around a subscribe box, so readers can get each new post on AI by email.'
  },
  {
    themeId: 'tidal',
    kitId: 'travel-blog',
    rationale: 'Big pictures and short posts suit a lighter, visual blog about the tools you try.'
  }
].slice(0, RECS);
// As the finder's prompt asks: the first choice by name, then when another would suit better, never a card's reason again.
const ANSWER =
  'Magazine suits an AI blog you post to often. Journal is calmer for long essays, and Newsletter for readers who would rather subscribe.';

const server = await new MockOpenAIServer().start();
const { app, win, errors } = await launch(join(WORK, 'app'), { SITEORIGIN_CATALOGUE_FIXTURE: join(WORK, 'catalogue') });
const cdp = await win.context().newCDPSession(win);
const pause = (ms) => win.waitForTimeout(ms);

await app.evaluate(({ ipcMain }) => {
  const swap = (channel, fn) => {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, fn);
  };
  swap('projects:recents', () => []);
  swap('projects:recentPicture', () => null);
});
await win.evaluate(
  (baseURL) =>
    window.builder.app.setSettings({
      appearance: 'system',
      ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native' } }
    }),
  server.baseURL
);

async function setTheme(theme, motion = 'reduce') {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: motion });
  await pause(250);
}

/** Every picture in sight drawn. */
async function settle() {
  const deadline = Date.now() + 30000;
  for (;;) {
    const pending = await win.evaluate(() => {
      const inView = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
      };
      const imgs = [...document.querySelectorAll('img')].filter(inView).filter((i) => !i.complete || i.naturalWidth === 0);
      const spinners = [...document.querySelectorAll('.kit-cover > .spinner')].filter(inView);
      return imgs.length + spinners.length;
    });
    if (!pending) break;
    if (Date.now() > deadline) throw new Error(`${pending} pictures in sight never finished loading`);
    await pause(200);
  }
  await pause(400);
}

/** A fresh Welcome at `viewport`, the finder open beside (or, when the window is too narrow, over) the pane. */
async function fresh(viewport = LAPTOP) {
  await win.setViewportSize(viewport);
  await win.evaluate(() => localStorage.removeItem('siteorigin.welcome.finderHidden'));
  await win.reload();
  await win.waitForSelector('.welcome-main');
  await win.locator('.welcome-hero').first().waitFor({ timeout: 30000 });
  await setTheme('light');
  const strip = win.locator('.welcome-finder-strip button');
  if (await strip.isVisible().catch(() => false)) await strip.click();
  await win.locator('.welcome-finder textarea').waitFor();
  // Each state starts from an empty conversation: the finder keeps one across a reload.
  const clear = win.locator('.welcome-finder').getByRole('button', { name: 'Clear conversation' });
  if ((await clear.count()) && (await clear.isEnabled())) {
    await clear.click();
    await win.locator('.welcome-finder .msg-ai').first().waitFor({ state: 'detached', timeout: 10000 });
  }
  await win.mouse.move(4, viewport.height - 4);
}

/** Ask the finder, scripted to recommend `designs` and answer `text`, and wait for its cards. */
async function ask(prompt, designs, text = ANSWER, extra = {}) {
  server.script(toolCallReply('recommend_designs', { designs, ...extra }), textReply(text));
  const box = win.locator('.welcome-finder textarea').first();
  await box.fill(prompt);
  await box.press('Enter');
  const cards = win.locator('.welcome-finder [aria-label="Recommended designs"] li');
  await cards.nth(designs.length - 1).waitFor({ state: 'attached', timeout: 60000 });
  assert.equal(await cards.count(), designs.length, `${designs.length} cards`);
  await win.locator('.welcome-finder .finder-turn-foot').last().waitFor();
  // Where the finder leaves the log as the answer lands: no scroll of the harness's own.
  await pause(600);
}

/** The answer's designs in view in the log, as a reader who scrolled to them has them. */
async function reveal() {
  await win
    .locator('.welcome-finder [aria-label="Recommended designs"]')
    .last()
    .evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' }));
  await pause(300);
}

/** Throws unless `locator`'s box lies inside the finder's log, so a state is never written with its subject off screen. */
async function inLog(locator, what) {
  const [box, log] = await Promise.all([locator.boundingBox(), win.locator('.welcome-finder .finder-log').boundingBox()]);
  if (
    !box ||
    !log ||
    box.y < log.y - 1 ||
    box.y + box.height > log.y + log.height + 1 ||
    box.x < log.x - 1 ||
    box.x + box.width > log.x + log.width + 1
  )
    throw new Error(`${what} is not inside the finder's log; refusing to write`);
}

/** The finder column (or the whole window) in each theme; `check` must be on screen. */
async function shot(state, check, { themes = LIGHT, whole = false, motion = 'reduce', before, still = true } = {}) {
  for (const theme of themes) {
    await setTheme(theme, motion);
    if (before) await before();
    if (still) await settle();
    // The conversation never scrolls sideways: only a carousel does, within itself.
    const sideways = await win.evaluate(() => {
      const log = document.querySelector('.welcome-finder .finder-log');
      return log ? log.scrollWidth - log.clientWidth : 0;
    });
    if (sideways > 0) throw new Error(`state "${state}" (${theme}): the finder's log scrolls sideways by ${sideways}px; refusing to write`);
    if (
      !(await win
        .locator(check)
        .first()
        .isVisible()
        .catch(() => false))
    )
      throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const view = win.viewportSize();
    const box = whole ? { x: 0, y: 0, ...view } : await win.locator('.welcome-finder').first().boundingBox();
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } });
    const path = join(OUT, `${state}--${theme}.png`);
    writeFileSync(path, Buffer.from(data, 'base64'));
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const cards = () => win.locator('.welcome-finder [aria-label="Recommended designs"] li');
/** Throws unless the carousel has come to rest on design `i` (counted from 0). */
async function current(i) {
  const at = await cards().evaluateAll((els) => els.findIndex((el) => el.classList.contains('is-current')));
  if (await win.locator('.welcome-finder .finder-rec-next').count()) assert.equal(at, i, `design ${i + 1} is the one in view`);
}

// ---- The answer at rest, at a laptop's size ----
await fresh();
await ask('I need a theme for my blog about AI', BLOG);
await shot('answer', '.welcome-finder [aria-label="Recommended designs"] li', { themes: BOTH });
await shot('answer-window', '.welcome-finder [aria-label="Recommended designs"] li', { whole: true });

// ---- Pointed at: the first card's picture under the pointer, its page swiping ----
await shot('hover-first', '.welcome-finder [aria-label="Recommended designs"] li', {
  motion: 'no-preference',
  before: async () => {
    await reveal();
    const pic = cards().first().locator('.starter-art, .kit-cover-card').first();
    await inLog(pic, 'the first picture');
    const b = await pic.boundingBox();
    await win.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await pause(1600);
  }
});
await win.mouse.move(4, LAPTOP.height - 4);

// ---- Moved on: the next control pressed where there is one, else the second card scrolled into view ----
await shot('second', '.welcome-finder [aria-label="Recommended designs"] li', {
  before: async () => {
    await reveal();
    const next = win.locator('.welcome-finder .finder-rec-next');
    if (await next.count()) {
      if (await next.isEnabled()) await next.click();
    } else
      await cards()
        .nth(1)
        .evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'start' }));
    await win.mouse.move(4, LAPTOP.height - 4);
    await pause(700);
    await current(1);
  }
});
await shot('last', '.welcome-finder [aria-label="Recommended designs"] li', {
  themes: BOTH,
  before: async () => {
    await reveal();
    const next = win.locator('.welcome-finder .finder-rec-next');
    if (await next.count()) {
      for (let i = 0; i < BLOG.length && (await next.isEnabled()); i++) await next.click();
    } else
      await cards()
        .last()
        .evaluate((el) => el.scrollIntoView({ block: 'end', inline: 'start' }));
    await win.mouse.move(4, LAPTOP.height - 4);
    await pause(700);
    await current(BLOG.length - 1);
  }
});

// ---- In motion: Next pressed with motion allowed, caught part-way to the next design ----
await shot('moving', '.welcome-finder [aria-label="Recommended designs"] li', {
  motion: 'no-preference',
  still: false,
  before: async () => {
    const prev = win.locator('.welcome-finder .finder-rec-prev');
    if (await prev.count()) while (await prev.isEnabled()) await prev.click();
    await settle();
    const next = win.locator('.welcome-finder .finder-rec-next');
    if (await next.count()) {
      await next.click();
      await pause(110);
    }
  }
});
await pause(800);

// ---- The keyboard: Next pressed twice from the keyboard, then Tab into the design it brought into view, to its Start ----
await fresh();
await ask('I need a theme for my blog about AI', BLOG);
await shot('keyboard-third', '.welcome-finder [aria-label="Recommended designs"] li', {
  before: async () => {
    await reveal();
    const third = cards().nth(Math.min(2, BLOG.length - 1));
    const start = third.getByRole('button', { name: /^Start/ }).first();
    const next = win.locator('.welcome-finder .finder-rec-next');
    if (await next.count()) {
      await next.focus();
      await win.keyboard.press('Enter');
      await pause(150);
      await win.keyboard.press('Enter');
      await pause(400);
      // Tab from Next goes into the design in view, never back to the first.
      await win.keyboard.press('Tab');
      assert.ok(
        await third.getByRole('button', { name: /^Preview/ }).evaluate((el) => el === document.activeElement),
        'Tab from Next reaches the third design’s Preview'
      );
      await win.keyboard.press('Tab');
    } else {
      // No carousel (the stack before it): Tab on from the first card's first control until the third card's Start.
      await cards().first().getByRole('button').first().focus();
      for (let i = 0; i < 20 && !(await start.evaluate((el) => el === document.activeElement)); i++) {
        await win.keyboard.press('Tab');
        await pause(120);
      }
    }
    assert.ok(await start.evaluate((el) => el === document.activeElement), 'the third card’s Start has the focus');
    if (BLOG.length > 3 && (await next.count())) {
      // Tab on from the design in view's last control goes into the next design, and Shift+Tab comes back.
      await win.keyboard.press('Tab');
      await pause(150);
      assert.ok(
        await cards()
          .nth(3)
          .getByRole('button', { name: /^Preview/ })
          .evaluate((el) => el === document.activeElement),
        'Tab from the third design’s Start reaches the fourth’s Preview'
      );
      await win.keyboard.press('Shift+Tab');
      await pause(150);
      assert.ok(await start.evaluate((el) => el === document.activeElement), 'Shift+Tab comes back to the third’s Start');
      await current(2);
    }
    await pause(700);
    await inLog(start, 'the focused Start');
  }
});

// ---- One recommendation, and a long reason ----
await fresh();
await ask('A personal blog for my notes on AI', [BLOG[1]], 'Journal from Foundation suits a personal notebook-style blog.', {
  fewer: 'Only Journal is a notebook-style blog.'
});
await shot('one', '.welcome-finder [aria-label="Recommended designs"] li');

// ---- None installed: every design's theme downloads, said once for the set ----
await fresh();
await ask(
  'I need a theme for my blog about AI',
  [BLOG[0], BLOG[2], BLOG[3]].filter(Boolean),
  'Magazine suits an AI blog you post to often. Newsletter is for readers who would rather subscribe, and Travel blog for a lighter, visual one.'
);
await shot('all-download', '.welcome-finder [aria-label="Recommended designs"]', {
  before: async () => {
    await reveal();
    assert.ok(await win.locator('.welcome-finder .finder-rec-note').isVisible(), 'the set says its themes download');
  }
});
await fresh();
await ask('A blog about AI', [
  {
    ...BLOG[0],
    rationale:
      'A magazine-style front page puts your newest essay first and keeps topic pages, an archive and search close behind it, so a reader who arrives from one post about language models can find your older pieces on agents, evaluation and tooling without hunting through a long list.'
  },
  ...BLOG.slice(1)
]);
await shot('long-reason', '.welcome-finder [aria-label="Recommended designs"] li', {
  before: async () => {
    await reveal();
    await inLog(cards().first().locator('.finder-rec-why'), 'the long reason');
  }
});

// ---- Sizes: a large monitor's column, and the window's smallest, where the finder lies over the pane ----
await fresh(LARGE);
await ask('I need a theme for my blog about AI', BLOG);
await shot('answer-large', '.welcome-finder [aria-label="Recommended designs"] li', { themes: ['dark'] });
await fresh(SMALLEST);
await ask('I need a theme for my blog about AI', BLOG);
await shot('answer-smallest', '.welcome-finder [aria-label="Recommended designs"] li', { whole: true });

await app.close();
await server.stop();
cleanup();

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
const missing = written.filter((p) => !files.includes(p.split('/').pop()));
if (missing.length || errors.length) {
  console.error('missing:', missing, 'renderer errors:', errors);
  process.exit(1);
}
console.log(`finder recommendations capture: ${written.length} images in ${OUT}`);
