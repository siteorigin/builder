// Design capture harness for a collaborator's AI panel in the remote shell (#769, #1806): its own requests to the host's
// AI. Captures the panel with AI off, empty before the first request (about the page, and about a selection), the mode
// and scope menus, a question being written, a draft about the whole site, a draft held while the host's AI is busy, a
// draft whose page the guest has left, a
// request at work, one waiting for the guest's answer to a widening question, one the guest let change the whole site, a
// finished history (a change, a question answered, one the host's setup stopped, one stopped), the last request brought
// back with ArrowUp, and every request spent.
//
// Guest states are pushed through the editor's own `remote:state` and `remote:ai` channels, and the main process's
// `remote:*` handlers are replaced with stubs that answer as the relay would (as design/live-ended.mjs does), so no
// relay and no AI provider is needed. Drives the real (built) app, in light and dark. Opt-in only, never part of
// `npm run test:e2e`:
//
//   npm run build && DESIGN_CAPTURE=1 [DESIGN_CAPTURE_DIR=/abs/out] node tests/e2e/design/remote-chat.mjs
//
// Every capture is checked on screen after it settles; a state that did not render throws instead of writing a
// plausible-looking wrong image. Files are named `{state}--{theme}.png`, cropped to the right panel; `context` is the
// whole window.
import { _electron as electron } from 'playwright';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (process.env.DESIGN_CAPTURE !== '1') {
  console.log('remote chat capture harness: set DESIGN_CAPTURE=1 to run');
  process.exit(0);
}
const OUT = process.env.DESIGN_CAPTURE_DIR ?? join(realpathSync(tmpdir()), 'so-design-capture', 'remote-chat');
mkdirSync(OUT, { recursive: true });
// Resolved, because Vite fails to import through a symlinked project path (macOS tmpdir is one).
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'so-remote-chat-')));
const BOTH = ['light', 'dark'];
const W = 1440;
const H = 900;
const INVITE = 'https://siteorigin.link/s/r7kq2mxa9pzt4hn8wbc3vdfe';

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, SITEORIGIN_USER_DATA: join(WORK, 'userdata'), OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '' }
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(String(e)));
await win.setViewportSize({ width: W, height: H });
await win.waitForSelector('.welcome');
await win.evaluate(() => window.builder.app.setSettings({ appearance: 'system' }));
await win.emulateMedia({ reducedMotion: 'reduce' });
const pause = (ms) => win.waitForTimeout(ms);
const written = [];
const skipped = [];
const dock = win.locator('#editor-dock');

async function setTheme(theme) {
  await win.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await pause(250);
}

/** The right panel, with a strip of the canvas beside it so its edge reads. */
async function dockClip() {
  const box = await dock.boundingBox();
  if (!box) throw new Error('the right panel is not on screen');
  const x = Math.max(0, Math.floor(box.x - 16));
  return { x, y: 0, width: Math.min(W - x, Math.ceil(box.width + 16)), height: H };
}

/** Capture a state; `check` (a locator) must be visible at the moment of capture. */
async function shot(state, check, { themes = BOTH, area = 'dock', keepPointer = false } = {}) {
  for (const theme of themes) {
    await setTheme(theme);
    if (!keepPointer) await win.mouse.move(W / 2, 140);
    await pause(200);
    const visible = await check
      .first()
      .isVisible()
      .catch(() => false);
    if (!visible) await win.screenshot({ path: join(OUT, `${state}--${theme}.failed.jpg`), type: 'jpeg' });
    if (!visible) throw new Error(`state "${state}" (${theme}) did not render its check; refusing to write`);
    const path = join(OUT, `${state}--${theme}.png`);
    await win.screenshot({ path, ...(area === 'dock' ? { clip: await dockClip() } : {}) });
    written.push(path);
    console.log('wrote', path);
  }
  await setTheme('light');
}

// ---- The relay, as the main process would answer for it ----
await app.evaluate(({ ipcMain, BrowserWindow }) => {
  const send = (channel, payload) => BrowserWindow.getAllWindows()[0].webContents.send(channel, payload);
  globalThis.__joinState = { phase: 'idle', ended: null };
  globalThis.__joinHost = null;
  globalThis.__joinAi = null;
  globalThis.__joinSend = send;
  globalThis.__aiSent = [];
  for (const ch of [
    'remote:join',
    'remote:leave',
    'remote:state',
    'remote:snapshot',
    'remote:presence',
    'remote:apply',
    'remote:ai',
    'remote:aiSend',
    'remote:aiStop',
    'remote:aiAnswer',
    'remote:notes'
  ])
    ipcMain.removeHandler(ch);
  ipcMain.handle('remote:state', () => globalThis.__joinState);
  ipcMain.handle('remote:join', (_e, opts) => {
    globalThis.__joinState = {
      phase: 'joining',
      joinId: `join-${Date.now()}`,
      relayUrl: 'https://siteorigin.link',
      roomId: 'r7kq2mxa9pzt4hn8wbc3vdfe',
      displayName: opts.displayName,
      hostConnected: false,
      reconnecting: false
    };
    send('remote:state', globalThis.__joinState);
    return { ok: true, state: globalThis.__joinState };
  });
  ipcMain.handle('remote:leave', () => {
    globalThis.__joinState = { phase: 'idle', ended: { reason: 'left', message: 'You left the live session.' } };
    send('remote:state', globalThis.__joinState);
  });
  ipcMain.handle('remote:snapshot', () => globalThis.__joinHost);
  ipcMain.handle('remote:presence', () => undefined);
  ipcMain.handle('remote:apply', () => ({ ok: false, error: { code: 'CANCELLED', message: 'Not in a capture.', recoverable: false } }));
  ipcMain.handle('remote:ai', () => globalThis.__joinAi);
  // A request is recorded, and taken as the run `__aiAccept` names when one is set (refused otherwise): the captures
  // then set how it stands themselves.
  globalThis.__aiAccept = null;
  ipcMain.handle('remote:aiSend', (_e, joinId, text, context) => {
    globalThis.__aiSent.push({ joinId, text, context });
    const runId = globalThis.__aiAccept;
    globalThis.__aiAccept = null;
    return runId ? { ok: true, runId } : { ok: false, message: 'Not in a capture.' };
  });
  ipcMain.handle('remote:aiStop', () => false);
  ipcMain.handle('remote:aiAnswer', () => false);
  ipcMain.handle('remote:notes', () => null);
});

/** Push a guest state through the editor's own channel, as the main process sends it. */
async function remote(patch) {
  await app.evaluate((_m, p) => {
    const base = globalThis.__joinState.phase === 'idle' ? {} : globalThis.__joinState;
    globalThis.__joinState = { ...base, ...p };
    globalThis.__joinSend('remote:state', globalThis.__joinState);
  }, patch);
  await pause(300);
}

/** This guest's requests to the host's AI, as the main process sends them. */
async function ai(access, turns = [], activeRunId = null) {
  await app.evaluate(
    (_m, next) => {
      globalThis.__joinAi = { joinId: globalThis.__joinState.joinId, ...next };
      globalThis.__joinSend('remote:ai', globalThis.__joinAi);
    },
    { access, turns, activeRunId }
  );
  await pause(350);
}

const MIN = 60_000;
const admitted = () => ({
  phase: 'admitted',
  hostConnected: true,
  reconnecting: false,
  guestId: 'g1',
  role: 'collaborator',
  projectName: 'Harbour Lane Studio',
  guestExpiresAt: null,
  sessionExpiresAt: Date.now() + 120 * MIN,
  relayClockOffsetMs: 0,
  hostRuntime: 'starting',
  previewRevision: null,
  previewUrl: null,
  previewProblem: null,
  tooLarge: false,
  participants: [
    { guestId: 'g1', displayName: 'Ann Whitaker', role: 'collaborator' },
    { guestId: 'g2', displayName: 'Mo Haddad', role: 'collaborator' }
  ]
});

// ---- A project of this computer's: its documents stand in for the host's ----
const sites = join(WORK, 'sites');
await win.evaluate(
  (dir) => window.builder.projects.create({ name: 'Harbour Lane Studio', parentDir: dir, starter: 'business', sampleImages: false }),
  sites
);
await win.waitForSelector('.editor');
await pause(2500);
const hostState = await win.evaluate(async () => (await window.builder.project.snapshot()).state);
await win.evaluate(() => window.builder.projects.close());
await win.waitForSelector('.welcome');
await pause(600);

// ---- Join as a collaborator and open the AI panel ----
await app.evaluate(
  (_m, state) => (globalThis.__joinHost = { revision: 1, state, readOnly: false, aiBusy: false, runtime: { state: 'starting' } }),
  hostState
);
await win.evaluate(() => window.dispatchEvent(new CustomEvent('builder-command', { detail: 'join-live' })));
await win.locator('.modal .join-live').waitFor();
{
  const dialog = win.locator('.modal');
  await dialog.locator('input').nth(0).fill(INVITE);
  await dialog.locator('input').nth(1).fill('Ann Whitaker');
  await dialog.getByRole('button', { name: 'Ask to join' }).click();
}
await pause(300);
await remote(admitted());
await win.waitForSelector('.editor .toolbar .remote-pill');
await pause(800);

const openAi = async () => {
  const toggle = win.locator('.rail-right [data-rail="ai"]');
  await toggle.waitFor();
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await win.locator('#editor-ai').waitFor();
  await pause(300);
};
await openAi();
const panel = win.locator('#editor-ai');
const box = panel.locator('textarea').first();

// ---- The requests the captures show ----
const done = (label) => ({ label, status: 'done' });
const ALLOWED = { allowed: true, turnsLeft: 3 };
const HERO = { scope: 'selection', page: 'Home', selection: 'Split hero' };
const EDIT = {
  runId: 'r1',
  about: HERO,
  request: 'Make the hero heading shorter and more confident',
  reply: 'I shortened the hero heading to “Repairs you can trust” and tightened the paragraph under it so it reads in one breath.',
  status: 'completed',
  activities: [done('Reading Home'), done('Updating content'), done('Checking Home at phone width')],
  question: null,
  result: {
    status: 'completed',
    summary: '',
    changes: [{ label: 'Changed the Split hero’s heading' }, { label: 'Shortened the Split hero’s intro text' }]
  }
};
const ASKED = {
  runId: 'r2',
  ask: true,
  about: { scope: 'page', page: 'Home' },
  request: 'Why does the services section look cramped on phones?',
  reply:
    'On phones the three service cards stay side by side, so each one is about 110px wide and the titles wrap onto three lines. The cards have no phone-width rule, so they keep their desktop layout. Stacking them on phones, or letting them scroll sideways, would give each card the full width.',
  status: 'no-changes',
  activities: [done('Reading Home'), done('Measuring Home at phone width')],
  question: null,
  result: { status: 'no-changes', summary: '', changes: [] }
};
const SETUP = {
  runId: 'r3',
  about: { scope: 'site', page: 'Home' },
  request: 'Add a short FAQ section above the footer with four common questions',
  reply: '',
  status: 'failed',
  activities: [],
  question: null,
  result: {
    status: 'failed',
    summary: 'The host’s AI isn’t set up to take this request right now. Ask the host to check their AI settings.',
    changes: [],
    setupFailure: true
  }
};
const STOPPED = {
  runId: 'r4',
  about: { scope: 'page', page: 'Home' },
  request: 'Try a darker background for the testimonials',
  reply: '',
  status: 'cancelled',
  activities: [done('Reading Home')],
  question: null,
  result: { status: 'cancelled', summary: 'Stopped.', changes: [] }
};
const WORKING = {
  runId: 'r5',
  about: HERO,
  request: 'Give the call to action button more contrast against the hero image',
  reply: 'The button sits on a light part of the photo, so',
  status: 'running',
  activities: [done('Reading Home'), done('Inspecting the selected element'), { label: 'Updating styles', status: 'running' }],
  question: null,
  result: null
};
const ASKING = {
  ...WORKING,
  reply: '',
  status: 'awaiting-input',
  activities: [done('Reading Home'), done('Inspecting the selected element')],
  question: {
    id: 'q1',
    text: 'This needs a change to the site’s button styles, which every page uses. Allow changes across the whole site?',
    choices: ['Yes, allow changes across the whole site', 'No, only change the selection'],
    widen: true
  }
};
const WIDENED = {
  ...WORKING,
  widened: true,
  reply: '',
  answers: [{ question: ASKING.question.text, answer: 'Yes, allow changes across the whole site' }],
  activities: [
    done('Reading Home'),
    done('Inspecting the selected element'),
    { label: 'Updating the site’s button styles', status: 'running' }
  ]
};

// ---- 1. AI off ----
await ai({ allowed: false, turnsLeft: null });
await shot('off', panel.getByText('AI editing is off'), { themes: ['light'] });

// ---- 2. Empty, about the page ----
await ai(ALLOWED);
await box.waitFor();
await shot('empty-page', box);
await shot('context', box, { themes: ['light'], area: 'window' });

// ---- 3. The mode menu, and a question (when the panel has them) ----
const modeButton = panel.locator('.composer-mode').first();
if (await modeButton.isVisible().catch(() => false)) {
  await modeButton.click();
  const menu = win.locator('[role="menu"]').last();
  await menu.waitFor();
  await shot('mode-menu', menu, { themes: ['light'], keepPointer: true });
  await menu.getByRole('menuitemradio', { name: /Ask/ }).click();
  await pause(250);
  await shot('empty-ask', panel.locator('.composer-mode.ask'));
  await box.fill('Which pages still use the old phone number?');
  await shot('draft-ask', box, { themes: ['light'] });
  await box.fill('');
  await modeButton.click();
  await win.locator('[role="menu"]').last().getByRole('menuitemradio', { name: /Edit/ }).click();
  await pause(250);
} else skipped.push('mode-menu', 'empty-ask', 'draft-ask');

// ---- 4. The scope menu, and a draft about the whole site (when the panel has them) ----
const scopeButton = panel.locator('button.scope-chip').first();
if (await scopeButton.isVisible().catch(() => false)) {
  await scopeButton.click();
  const menu = win.locator('[role="menu"]').last();
  await menu.waitFor();
  await shot('scope-menu', menu, { themes: ['light'], keepPointer: true });
  await menu.getByRole('menuitemradio', { name: /Whole site/ }).click();
  await pause(250);
  await box.fill('Use the warmer brand colour for every button on the site');
  await shot('draft-site', panel.locator('.scope-chip.site'));
  await box.fill('');
  await scopeButton.click();
  await win
    .locator('[role="menu"]')
    .last()
    .getByRole('menuitemradio', { name: /This page/ })
    .click();
  await pause(250);
} else skipped.push('scope-menu', 'draft-site');

// ---- 5. A draft about the page, then held while the host's AI works on another request ----
await box.fill('Make the hero heading shorter and more confident');
await shot('draft-page', box, { themes: ['light'] });
const busy = async (aiBusy) => {
  await app.evaluate((_m, on) => {
    const host = { ...globalThis.__joinHost, revision: globalThis.__joinHost.revision + 1, aiBusy: on };
    globalThis.__joinHost = host;
    globalThis.__joinSend('remote:changed', { joinId: globalThis.__joinState.joinId, snapshot: host });
  }, aiBusy);
  await pause(400);
};
await busy(true);
await shot('busy', panel.getByText('busy with another request'), { themes: ['light'] });
await busy(false);
// The guest opens another page with the draft still written about Home: it waits for them to choose again.
const sidebar = win.locator('#editor-sidebar');
await sidebar.getByText('About', { exact: true }).first().click();
await pause(500);
await shot('moved', panel.getByText('You’ve moved since you started writing'), { themes: ['light'] });
await sidebar.getByText('Home', { exact: true }).first().click();
await pause(500);
await box.fill('');
await pause(200);

// ---- 6. Empty, about a selection ----
await win.locator('.rail [aria-label="Layers"]').click();
await win.locator('.list-item', { hasText: 'Split hero' }).first().click();
await pause(300);
await openAi();
await shot('empty-selection', box, { themes: ['light'] });

// ---- 7. A request sent from the panel at work, then waiting for the guest's answer ----
await ai({ allowed: true, turnsLeft: 2 }, [EDIT]);
await app.evaluate((_m, runId) => (globalThis.__aiAccept = runId), WORKING.runId);
await box.fill(WORKING.request);
await box.press('Enter');
await pause(300);
await ai({ allowed: true, turnsLeft: 1 }, [EDIT, WORKING], WORKING.runId);
await shot('running', panel.getByText('Updating styles'));
await ai({ allowed: true, turnsLeft: 1 }, [EDIT, ASKING], ASKING.runId);
await shot('question', panel.getByText('Allow changes across the whole site?'));
await ai({ allowed: true, turnsLeft: 1 }, [EDIT, WIDENED], WIDENED.runId);
await shot('running-widened', panel.getByText('Updating the site’s button styles'), { themes: ['light'] });

// ---- 8. A finished history ----
await ai({ allowed: true, turnsLeft: 2 }, [EDIT, ASKED, SETUP, STOPPED]);
await shot('populated', panel.getByText('Try a darker background for the testimonials'));

// ---- 9. The last request brought back with ArrowUp ----
await box.focus();
await box.press('ArrowUp');
await pause(250);
if ((await box.inputValue()) === STOPPED.request) await shot('recall', box, { themes: ['light'], keepPointer: true });
else skipped.push('recall');
await box.fill('');

// ---- 10. Every request spent ----
await ai({ allowed: true, turnsLeft: 0 }, [EDIT, ASKED, SETUP, STOPPED]);
await shot('spent', panel.getByText('Try a darker background for the testimonials'), { themes: ['light'] });

// ---- Done ----
const sent = await app.evaluate(() => globalThis.__aiSent);
if (sent.length) console.log('requests sent during the capture:', JSON.stringify(sent));
await app.close();
rmSync(WORK, { recursive: true, force: true });
const files = readdirSync(OUT).filter((f) => f.endsWith('.png'));
console.log(
  `wrote ${written.length} captures (${files.length} PNGs in ${OUT})${skipped.length ? `; not on this panel: ${skipped.join(', ')}` : ''}`
);
if (errors.length) {
  console.error('page errors:\n' + errors.join('\n'));
  process.exit(1);
}
