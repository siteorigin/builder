// Design capture for setting up AI before a provider is connected (#6137): the editor's AI panel as it first opens, the
// free tier's confirm step, the empty chat once it is chosen, the step with a used-up allowance, a project with earlier
// conversations, the smallest window, App settings as the panel opens it, and Welcome's Find a theme with AI column in
// its setup and ready states. Opt-in only, never part of `npm run test:e2e`, and it never calls a real provider:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/ai-setup.mjs
//
// The free tier and the local model are a loopback fixture (tests/unit/mock-openai-server.ts): the allowance is used up
// by a connection test it refuses with the service's own `quota_exhausted` envelope, and the Welcome column's model is
// its model list. Earlier conversations are written to the project's own chat storage before it opens again. Each
// capture checks its state on screen after it settles and throws rather than writing a wrong image. Files are
// `{state}--{theme}.png`.
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, launch, scratch } from '../harness.mjs';
import { MockOpenAIServer } from '../../unit/mock-openai-server.ts';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('AI setup capture: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'ai-setup');
mkdirSync(OUT, { recursive: true });
const { WORK, cleanup } = scratch('design-ai-setup');
const BOTH = ['light', 'dark'];
const LIGHT = ['light'];
const LAPTOP = { width: 1440, height: 900 };
const SMALLEST = { width: 1100, height: 700 }; // The window's minimum size.
const COLUMN = '.ai-column';
const FINDER = '.welcome-finder';
const written = [];

const server = await new MockOpenAIServer().start();
const { app, win, errors } = await launch(WORK, { SITEORIGIN_HOSTED_AI_URL: new URL(server.baseURL).origin });
const pause = (ms) => win.waitForTimeout(ms);
const settingsAsInstalled = await win.evaluate(() => window.builder.app.getSettings());

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await pause(250);
}

/** `clip` (or the window) in each theme; `check` must be visible at the moment of capture. */
async function shot(state, check, { themes = LIGHT, clip = COLUMN } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    await win.mouse.move(700, 880);
    await pause(200);
    const visible = await (typeof check === 'string' ? win.locator(check) : check)
      .first()
      .waitFor({ state: 'visible', timeout: 8000 })
      .then(
        () => true,
        () => false
      );
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render "${check}"; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    if (clip) await win.locator(clip).first().screenshot({ path });
    else await win.screenshot({ path });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

const button = (name, within = COLUMN) => win.locator(within).getByRole('button', { name, exact: true });
/** The free tier's first button: the confirm step's way in, or (before it existed) the choice itself. */
const freeButton = (within = COLUMN) =>
  win
    .locator(within)
    .getByRole('button', { name: /^(Set up free SiteOrigin AI|Use free SiteOrigin AI)$/ })
    .first();
const hasConfirm = async (within = COLUMN) => (await button('Set up free SiteOrigin AI', within).count()) > 0;

/** Providers as main holds them now: Settings reads them again as it opens, and Escape puts it away. */
async function refreshProviders() {
  await button('Use your own key or local model').click();
  await win.locator('.modal').first().waitFor();
  await pause(800);
  await win.keyboard.press('Escape');
  await pause(500);
}

// ---- Welcome's column, before AI is set up ----
await win.waitForSelector('.welcome');
await win.setViewportSize(LAPTOP);
await pause(600);
if (await win.locator(FINDER).count()) {
  await shot('welcome-setup', FINDER, { themes: BOTH, clip: FINDER });
  if (await hasConfirm(FINDER)) {
    await button('Set up free SiteOrigin AI', FINDER).click();
    await shot('welcome-confirm', `${FINDER} :text("Use free SiteOrigin AI?")`, { clip: FINDER });
    await button('Back', FINDER).click();
    await pause(300);
  }
} else console.log('Welcome shows no Find a theme with AI column; its states are not captured');

// ---- A project with no provider: the panel as it first opens ----
await createProject(win, { name: 'Harbour Lane Studio', parentDir: join(WORK, 'sites'), starter: 'business', sampleImages: true });
await pause(1200);
if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail-right [data-rail="ai"]').click();
await pause(600);
await shot('setup', freeButton(), { themes: BOTH });
await shot('setup-window', freeButton(), { clip: null });
console.log('conversation bar before a chat can start:', (await win.locator(`${COLUMN} .chat-head`).count()) ? 'shown' : 'hidden');

// ---- The smallest window, fresh: both ways to start must be in view without scrolling ----
await win.setViewportSize(SMALLEST);
await pause(800);
await shot('smallest', freeButton(), { clip: null });
const inView = await win.evaluate(() =>
  [...document.querySelectorAll('.ai-column .ai-setup button')].every((b) => b.getBoundingClientRect().bottom <= innerHeight)
);
console.log('smallest window, every setup button in view:', inView);
await win.setViewportSize(LAPTOP);
await pause(600);

/** What has focus, in a few words, for the keyboard contract's log lines. */
const focused = () =>
  win.evaluate(() => `${document.activeElement?.tagName} "${document.activeElement?.textContent?.trim().slice(0, 40)}"`);

// The free tier's confirm step, from the keyboard: its heading takes focus, Escape gives it back to the way in, and
// choosing puts the caret in the message box. Then the empty chat once it is chosen.
if (!(await hasConfirm())) throw new Error('the setup offers no "Set up free SiteOrigin AI"');
await button('Set up free SiteOrigin AI').focus();
await win.keyboard.press('Enter');
await pause(300);
console.log('confirm step opened, focus on:', await focused());
await shot('confirm', button('Back'), { themes: BOTH });
await win.keyboard.press('Escape');
await pause(300);
console.log('Escape, focus on:', await focused());
await button('Set up free SiteOrigin AI').click();
await pause(300);
await button('Use free SiteOrigin AI').click();
await pause(600);
console.log('confirmed, focus on:', await focused());
await shot('connected', `${COLUMN} .composer textarea`, { themes: BOTH });

// ---- Own key or local model: App settings as the panel opens it ----
const snap = await win.evaluate(() => window.builder.project.snapshot());
const home = snap.state.pages[snap.state.site.homePageId];
const [{ dir: projectDir }] = await win.evaluate(() => window.builder.projects.recents());
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');

// ---- Earlier conversations, no provider: the project opens on its latest, and New starts a blank one ----
const snapAt = new Date(Date.UTC(2026, 10, 20, 9, 0)).toISOString();
const chatDir = join(projectDir, '.siteorigin', 'sessions', 'chat');
mkdirSync(chatDir, { recursive: true });
writeFileSync(
  join(chatDir, 'c_seedhero.json'),
  JSON.stringify({
    id: 'c_seedhero',
    title: 'Rewrite the home page hero to sound warmer',
    createdAt: snapAt,
    messages: [
      {
        id: 'm_u1',
        role: 'user',
        text: 'Rewrite the home page hero to sound warmer',
        time: snapAt,
        runId: 'r_1',
        context: { pageId: home.id, pageTitle: home.title, selection: null, selectionLabel: null, viewport: 1280 }
      },
      {
        id: 'm_a1',
        role: 'assistant',
        text: 'I rewrote the hero so it speaks directly to homeowners.',
        time: snapAt,
        runId: 'r_1',
        model: { provider: 'openai', id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
        activities: [{ id: 'a1', label: 'Updating content', status: 'done' }],
        result: {
          status: 'completed',
          summary: 'I rewrote the hero so it speaks directly to homeowners.',
          changes: [],
          validation: [],
          canUndo: false
        }
      }
    ]
  })
);
const reopened = await win.evaluate((d) => window.builder.projects.open(d), projectDir);
if (!reopened.ok) throw new Error(`the project did not open again: ${JSON.stringify(reopened)}`);
await win.waitForSelector('.editor');
await pause(1500);
if ((await win.locator('.rail-right [data-rail="ai"]').getAttribute('aria-pressed')) !== 'true')
  await win.locator('.rail-right [data-rail="ai"]').click();
await pause(600);
const listed = await win.evaluate(() => window.builder.ai.conversations());
if (!listed.list.some((c) => c.id === 'c_seedhero')) throw new Error('the earlier conversation was not listed');
console.log('open conversation:', listed.active.id, 'listed:', listed.list.map((c) => c.id).join(', '));
const newButton = win.locator(`${COLUMN} .chat-new`);
// Clicked without the pointer: New turns disabled under it, which never hears the pointer leave, and its tooltip would
// sit over the setup in the capture.
if (!(await newButton.isDisabled())) await newButton.evaluate((b) => b.click());
await pause(800);
await shot('history', `${COLUMN} .chat-head`);

// ---- The allowance used up: the service's refusal of a connection test is what the panel says next ----
server.script(
  { body: JSON.stringify({ access_token: 'test-session-on-loopback', expires_in: 900, token_type: 'Bearer' }) },
  { status: 429, body: JSON.stringify({ error: { code: 'quota_exhausted', message: 'x', reset_at: '2026-12-16T00:00:00Z' } }) }
);
const tested = await win.evaluate(() => window.builder.ai.testProvider('siteorigin')).catch((e) => String(e));
console.log('free tier check:', JSON.stringify(tested));
await refreshProviders();
await button('Set up free SiteOrigin AI').click();
await shot('quota', `${COLUMN} :text("allowance is used up")`, { themes: BOTH });
await button('Back').click();

// ---- Use your own key or local model: App settings at AI assistant ----
await button('Use your own key or local model').click();
await shot('settings', '.modal :text("AI assistant")', { clip: '.modal' });
await win.keyboard.press('Escape');
await pause(400);

// ---- Welcome's column with a model ready ----
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await win.evaluate(
  (baseURL) =>
    window.builder.app.setSettings({
      appearance: 'system',
      ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL, allowRemote: false, toolMode: 'native' } }
    }),
  server.baseURL
);
await win.reload();
await win.waitForSelector('.welcome');
await pause(1500);
if (await win.locator(FINDER).count()) await shot('welcome-ready', `${FINDER} textarea`, { clip: FINDER });
await win.evaluate((s) => window.builder.app.setSettings({ ai: s.ai }), settingsAsInstalled);

await app.close();
await server.stop();
cleanup();

const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
const missing = written.filter((p) => !files.includes(p.split('/').pop()));
if (missing.length || errors.length) {
  console.error('missing:', missing, 'renderer errors:', errors);
  process.exit(1);
}
console.log(`AI setup capture: ${written.length} images in ${OUT}`);
