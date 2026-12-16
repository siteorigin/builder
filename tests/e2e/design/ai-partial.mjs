// Design capture harness for an AI request that only partly finished (#6772): the card that says what changed, what is
// still to do and what needs a person, with its ways on (Continue) and back (Undo all). Opt-in only, never part of
// `npm run test:e2e`, and it never calls a real provider:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] [DESIGN_ONLY=regex] node tests/e2e/design/ai-partial.mjs
//
// Three cases of the same request, "a Pricing page linked from the header and footer", which added the page and the
// header link and ran out of steps before the footer:
//  - fresh: the run went through the app's real adapter and orchestrator, with a local model scripted reply by reply,
//    so History holds its step and the card lists each change from it. Its result is then recorded as the unfinished
//    turn it stands for (the checks a scripted model can't produce), through the project's own chat storage.
//  - gone: History still names the turn's step, but no longer holds what it changed.
//  - lost: History let the step go altogether, so the changes may or may not still be in the site.
// Each capture is verified on screen after it settles; a state that did not render throws instead of writing an image.
// Files are `ai-partial-{state}--{theme}.png`: the AI column only, at the display's density.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockOpenAIServer, envelopeReply } from '../../unit/mock-openai-server.ts';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('Partial AI result capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'ai-partial');
mkdirSync(OUT, { recursive: true });
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-design-partial-')));
const THEMES = ['light', 'dark'];
const ONLY = process.env.DESIGN_ONLY ? new RegExp(process.env.DESIGN_ONLY) : null;

const server = await new MockOpenAIServer().start();
const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
const pause = (ms) => win.waitForTimeout(ms);
await win.waitForSelector('.welcome');
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('app://editor/'));
  w.unmaximize();
  w.setContentSize(1440, 900);
});
await pause(600);
const size = await win.evaluate(() => [innerWidth, innerHeight]);
if (size[0] !== 1440 || size[1] !== 900) throw new Error(`window is ${size.join('x')}, expected 1440x900`);
const frame = win.frameLocator('.frame-box iframe');
const written = [];

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme });
  await pause(250);
}

/** Capture the AI column in each theme; `check` must be visible inside it at the moment of capture. */
async function shot(state, check, { themes = THEMES } = {}) {
  if (ONLY && !ONLY.test(state)) return;
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(700, 450);
    await pause(150);
    const visible = await win
      .locator(check)
      .first()
      .waitFor({ state: 'visible', timeout: 8000 })
      .then(
        () => true,
        () => false
      );
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `ai-partial-${state}--${theme}.png`);
    await win.locator('.ai-column').screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const openAiTab = async () => {
  if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
    await win.locator('.rail-right [data-rail="ai"]').click();
  await pause(300);
};

/** Drag the AI column's edge to a width, and confirm it took. */
async function setDockWidth(width) {
  const box = await win.locator('.ai-column').boundingBox();
  const handle = await win.locator('.seam.right.ai .resizer').boundingBox();
  const y = handle.y + handle.height / 2;
  await win.mouse.move(handle.x + handle.width / 2, y);
  await win.mouse.down();
  await win.mouse.move(handle.x + handle.width / 2 + (box.width - width), y, { steps: 6 });
  await win.mouse.up();
  await win.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await win.mouse.move(10, 10);
  await pause(250);
  const now = (await win.locator('.ai-column').boundingBox()).width;
  if (Math.abs(now - width) > 2) throw new Error(`AI column is ${now}px wide, expected ${width}`);
}

const REQUEST = 'Build out a Pricing page with three plans and link it from the header and footer';
const SUMMARY =
  'I added the **Pricing** page with three plans and linked it from the header. I ran out of steps before linking it from the footer.';
// The checks the run ends with, as the agent writes them: the step limit it stopped at is the part still to do, and the
// layout check names the page and width it measured, once the page exists (`checksOn`).
const checksOn = (pricingId) => [
  { status: 'issue', text: 'Stopped at the limit of 50 model replies before the request was finished.', remaining: true, stop: true },
  { status: 'issue', text: 'Content is wider than the screen at phone width on Pricing.', pageId: pricingId, viewport: 'phone' },
  { status: 'unverified', text: 'Could not check the contact form at tablet width.' },
  { status: 'pass', text: 'Project structure, links and references are valid.' },
  { status: 'pass', text: 'All components build without errors.' }
];
const MODEL = { provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' };
const done = (id, label) => ({ id, label, status: 'done' });
const ACTIVITIES = [
  done('p1', 'Reading the project'),
  done('p2', 'Adding Pricing page'),
  done('p3', 'Adding sections'),
  done('p4', 'Updating shared navigation'),
  { id: 'p5', label: 'Checking Pricing at phone width', status: 'error', detail: 'Content is wider than the screen.' },
  done('p6', 'Checking the result')
];

// ---- A real run, through a local model scripted reply by reply ----
await win.evaluate(
  (baseURL) =>
    window.builder.app.setSettings({
      appearance: 'system',
      ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'constrained-json' } }
    }),
  server.baseURL
);
await win.reload();
await win.waitForSelector('.welcome');
const sites = join(WORK, 'sites');
const made = await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: true }),
  sites
);
if (!made.ok) throw new Error(`project not made: ${JSON.stringify(made)}`);
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1200);
await openAiTab();
server.script(
  envelopeReply(
    'upsert_page_with_sections',
    {
      slug: 'pricing',
      title: 'Pricing',
      addToHeaderNav: true,
      sections: [
        { componentId: 'intro.page', props: { heading: 'Pricing', lead: 'Three plans for homes of every size.' } },
        { componentId: 'pricing.plans' }
      ]
    },
    'Adding Pricing page'
  ),
  envelopeReply('finish', { message: SUMMARY })
);
const message = win.getByRole('textbox', { name: 'Message' });
await message.fill(REQUEST);
await message.press('Enter');
await win.locator('.chat-log .result-card').last().waitFor({ timeout: 60000 });
await pause(1500);
const after = await win.evaluate(() => window.builder.project.snapshot());
const step = [...after.history.entries].reverse().find((e) => e.source === 'ai' && e.runId);
if (!step)
  throw new Error(
    `the scripted run left no AI step in History; the card reads: ${await win.locator('.chat-log .result-card').last().innerText()}\n` +
      server.requests
        .filter((r) => r.method === 'POST')
        .map(
          (r) =>
            JSON.stringify(r.body.messages.slice(-2)).slice(0, 1500) +
            '\nTOOLS ' +
            JSON.stringify(r.body.response_format ?? r.body.tools).slice(0, 1500)
        )
        .join('\n---\n')
  );
const pricing = Object.values(after.state.pages).find((p) => p.title === 'Pricing');
if (!pricing) throw new Error('the scripted run did not add the Pricing page');
const [{ dir: projectDir }] = await win.evaluate(() => window.builder.projects.recents());
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');

// ---- Recorded as the unfinished turn it stands for, through the project's own chat storage ----
const chatDir = join(projectDir, '.siteorigin', 'sessions', 'chat');
const files = readdirSync(chatDir).filter((f) => f.endsWith('.json'));
const runFile = files.find((f) => readFileSync(join(chatDir, f), 'utf8').includes(step.runId));
if (!runFile) throw new Error(`no stored conversation holds run ${step.runId}`);
const conv = JSON.parse(readFileSync(join(chatDir, runFile), 'utf8'));
conv.title = 'Build out a Pricing page and link it everywhere';
const reply = conv.messages.findLast((m) => m.role === 'assistant' && m.runId === step.runId);
if (!reply?.result) throw new Error('the stored run has no result');
Object.assign(reply, {
  model: MODEL,
  text: SUMMARY,
  activities: ACTIVITIES,
  result: {
    ...reply.result,
    status: 'partial',
    summary: SUMMARY,
    validation: checksOn(pricing.id).map((c) => c.text),
    checks: checksOn(pricing.id),
    incomplete: true,
    canUndo: true
  }
});
for (const m of conv.messages) if (m.role === 'user' && m.runId === step.runId) m.model = MODEL;
writeFileSync(join(chatDir, runFile), JSON.stringify(conv));

// The same request in two more conversations, with History no longer holding it: its step named but its changes gone,
// and its step let go altogether.
const seeded = (id, runId, title, minutes, { request = REQUEST, summary = SUMMARY, checks = checksOn(pricing.id) } = {}) => {
  const t = (min) => new Date(Date.UTC(2026, 10, 20, 9, min)).toISOString();
  const ctx = { pageId: after.state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 };
  return {
    id,
    title,
    createdAt: t(minutes),
    messages: [
      { id: `${id}_u`, role: 'user', text: request, time: t(minutes), context: ctx, runId },
      {
        id: `${id}_a`,
        role: 'assistant',
        text: summary,
        time: t(minutes + 1),
        runId,
        model: MODEL,
        activities: ACTIVITIES,
        result: {
          status: 'partial',
          summary,
          changes: [
            { label: 'Added page “Pricing” (/pricing)', pageId: pricing.id },
            { label: 'Added Plan cards to Pricing', pageId: pricing.id },
            { label: 'Updated the shared header navigation', owner: { kind: 'shell', id: 'header' }, nodeId: 'n_header' }
          ],
          validation: checks.map((c) => c.text),
          checks,
          incomplete: true,
          canUndo: true
        }
      }
    ]
  };
};
// The gone case also left a task it can name: a page it never created, listed under Not finished with why it stopped.
writeFileSync(
  join(chatDir, 'c_seedgone.json'),
  JSON.stringify(
    seeded('c_seedgone', 'r_seedgone', 'Pricing page, history gone', 1, {
      request: 'Build out Pricing and FAQ pages and link them from the header',
      summary:
        'I added the **Pricing** page with three plans and linked it from the header. I ran out of steps before building the FAQ page.',
      checks: [{ status: 'issue', text: 'The page “FAQ” (/faq/) was not created.', remaining: true }, ...checksOn(pricing.id)]
    })
  )
);
writeFileSync(join(chatDir, 'c_seedlost.json'), JSON.stringify(seeded('c_seedlost', 'r_seedlost', 'Pricing page, step let go', 2)));

// A provider is set up (a placeholder key; nothing is ever sent), so the unfinished turn can be continued.
await win.evaluate(() => window.builder.ai.setKey('openai', 'sk-design-capture-not-a-real-key'));
await win.evaluate(() => window.builder.app.setSettings({ ai: { provider: 'openai', models: { openai: 'gpt-6.2-sol' } } }));
await win.reload();
await win.waitForSelector('.recent-card');
await win.locator('.recent-card', { hasText: 'Harbour Lane Studio' }).click();
await win.waitForSelector('.editor');
await frame.locator('h1').first().waitFor({ timeout: 90000 });
await pause(1200);
await openAiTab();

async function openConversation(title) {
  await win.getByRole('button', { name: /^Conversations and branches/ }).click();
  await pause(300);
  await win.locator('.branch-switcher [role="treeitem"]', { hasText: title }).click();
  await pause(600);
}

/** Tell the renderer `runId` is the newest step in undo history, though History no longer holds what it changed. */
async function markUndoable(runId) {
  const s = await win.evaluate(() => window.builder.project.snapshot());
  const history = {
    ...s.history,
    canUndo: true,
    entries: [
      ...s.history.entries,
      { id: 'h_seedgone', label: 'AI edit', source: 'ai', time: s.history.entries.at(-1)?.time, applied: true, runId }
    ]
  };
  await app.evaluate(
    ({ BrowserWindow }, next) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().startsWith('app://editor/'))
        .webContents.send('project:changed', { seq: 0, base: null, revision: next.revision, snapshot: next }),
    { ...s, history }
  );
  await pause(300);
}

/** Open the card's activity: its steps and every check. */
async function openActivity() {
  await win.locator('.chat-log .result-card').last().locator('[aria-expanded="false"]', { hasText: /step/ }).last().click();
  await pause(300);
}
async function closeActivity() {
  await win.locator('.chat-log .result-card').last().locator('[aria-expanded="true"]', { hasText: /step/ }).last().click();
  await pause(200);
}
/** The thread as it opens: scrolled to its latest turn, the card's actions in view. */
const toEnd = async () => {
  await win.locator('.chat-log').evaluate((el) => (el.scrollTop = el.scrollHeight));
  await pause(250);
};
const toTop = async () => {
  await win
    .locator('.chat-log .msg-user')
    .last()
    .evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await pause(250);
};

// ---- Fresh: History holds the turn's changes ----
await openConversation('Build out a Pricing page and link it everywhere');
await toEnd();
await shot('fresh', '.chat-log .result-card.partial >> text=Continue');
await toTop();
await shot('fresh-top', '.chat-log .result-card.partial .result-head');
await openActivity();
await shot('fresh-activity', '.chat-log .result-card.partial .reply-details');
await closeActivity();
// A change opened to show what changed in it.
const row = win.locator('.chat-log .result-card.partial button.turn-row-toggle').first();
if (await row.count()) {
  await row.click();
  await pause(400);
  await shot('fresh-row', '.chat-log .result-card.partial .turn-row-diff');
  await row.click();
  await pause(200);
}
// The column at its narrowest, then back to the width it opened at.
const opened = Math.round((await win.locator('.ai-column').boundingBox()).width);
await setDockWidth(300);
await toEnd();
await shot('fresh-narrow', '.chat-log .result-card.partial >> text=Continue');
await setDockWidth(opened);

// ---- Gone: History names the step but no longer holds what it changed ----
await openConversation('Pricing page, history gone');
await markUndoable('r_seedgone');
await toTop();
await shot('gone-top', '.chat-log .result-card.partial .result-head', { themes: ['light'] });
await toEnd();
await shot('gone', '.chat-log .result-card.partial >> text=Continue');
await openActivity();
await shot('gone-activity', '.chat-log .result-card.partial .reply-details');
await closeActivity();

// ---- Lost: History let the step go, so the request can no longer be continued ----
await openConversation('Pricing page, step let go');
await toEnd();
await shot('lost', '.chat-log .result-card.partial');

await win.evaluate(() => window.builder.projects.close());
await app.close();
await server.stop?.();
if (errors.length) throw new Error(`page errors:\n${errors.join('\n')}`);
const onDisk = readdirSync(OUT).filter((f) => f.startsWith('ai-partial-') && f.endsWith('.png'));
for (const p of written) if (!onDisk.includes(p.split('/').at(-1))) throw new Error(`missing ${p}`);
console.log(`AI partial captures: ${written.length} written to ${OUT}`);
