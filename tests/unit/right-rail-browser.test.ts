/**
 * The right rail (#2965), in the real editor with its own styles: at the window's right edge, the left rail's match, it
 * holds AI, a rule, then the Inspector and Site styles. Each button shows its panel and the pressed one hides it, the
 * rail staying; the pressed buttons are always what the window shows, whichever way a panel was opened: the rail, the
 * shortcuts, the View menu, Ask AI, Inspect, the links that lead to Site styles or the Inspector, and the command menu.
 * One Tab stop, the arrow keys between its buttons, each named by the app's tooltip with its shortcut. A guest's role
 * and Content mode leave out what they don't open.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://right-rail.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Editor } from ${renderer('Editor')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { askAiAbout, inspectElement, openSiteStyles } from ${renderer('lib/actions')};`,
  `import { openEditorDestination } from ${renderer('lib/open-destination')};`,
  `import { runViewMenuAction } from ${renderer('lib/view-menu')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'window.__store = useStore;',
  'window.__set = setState;',
  // The editor's own ways in, as its menus, links and buttons call them.
  'window.__routes = { askAiAbout, inspectElement, openSiteStyles, openEditorDestination, runViewMenuAction };',
  'const state = window.__project;',
  "const key = window.__remote ? 'remote:j1' : 'w1';",
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, selection: null, rightTab: 'inspect', dockOpen: true, aiOpen: false,",
  "  ...(window.__remote ? { remote: window.__remote, remoteAi: { joinId: 'j1', access: { allowed: true, turnsLeft: 3 }, turns: [], activeRunId: null } } : {}),",
  "  settings: { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false }, providers: [], conversation: { id: 'c_1', title: 'New', createdAt: '2026-12-01T00:00:00.000Z', messages: [] },",
  "  snapshot: { state, revision: 1, workspaceKey: key, conflicts: [], recentExports: [], diagnostics: [], recoveryNotes: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Editor)));"
].join('\n');

/**
 * The preload bridge, on macOS: every call answers nothing, whether its answer is awaited or used at once, so Site
 * styles can show; the app is no development build.
 */
const BRIDGE = `
  const any = (called) => new Proxy(function () {}, {
    get: (_, key) => (key === 'platform' ? 'darwin' : key === 'info' ? () => Promise.resolve({ dev: false }) : key === 'then' ? (called ? (ok, fail) => Promise.resolve(undefined).then(ok, fail) : undefined) : typeof key === 'symbol' ? undefined : any(false)),
    apply: () => any(true)
  });
  window.builder = any(false);
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'right-rail', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the editor did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
type Role = 'collaborator' | 'viewer' | 'copy-editor';
/** What the window shows on the right, and what the rail presses. */
type Shown = { dock: string | null; ai: boolean; pressed: string[] };

describe.skipIf(!browserInstalled)('the right rail (#2965)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const starter = createStarterState('business', 'Test Studio', false);
  const homeId = starter.site.homePageId;
  const nodeId = starter.pages[homeId].rootIds[0];
  const packs = json(listThemes());

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    // The editor's own errors only: the bridge stand-in answers every call with nothing a caller can use.
    expect(errors.filter((e) => !/is not a function|Cannot read properties of undefined|convert object to primitive/i.test(e))).toEqual([]);
    errors = [];
  });

  const open = async (width: number, opts: { role?: Role; content?: boolean } = {}) => {
    const context = await browser.newContext({ viewport: { width, height: 860 }, reducedMotion: 'reduce' });
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const project = opts.content ? { ...starter, manifest: { ...starter.manifest, editingMode: 'content' } } : starter;
    const remote = opts.role
      ? { phase: 'admitted', joinId: 'j1', relayUrl: 'https://relay.test', roomId: 'r1', displayName: 'Guest', hostConnected: true, reconnecting: false, guestId: 'g1', role: opts.role, projectName: 'Acme', guestExpiresAt: null, sessionExpiresAt: null, relayClockOffsetMs: 0, hostRuntime: 'ready', previewRevision: 1, previewUrl: null, previewProblem: null, tooLarge: false, participants: [] }
      : null;
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      if (path !== '/') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="height:100vh;margin:0"><div id="root" style="height:100%"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__packs = ${packs}; window.__remote = ${json(remote)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.rail-right').waitFor();
    return page;
  };

  const rail = () => page!.getByRole('toolbar', { name: 'Right panels' });
  const item = (name: string) => rail().getByRole('button', { name, exact: true });
  const names = () => page!.locator('.rail-right button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
  /** The view the right panel shows (by its drawn region), whether the AI column shows, and the pressed buttons. */
  const shown = () =>
    page!.evaluate<Shown>(`(() => {
      const drawn = (el) => !!el && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
      const view = [...document.querySelectorAll('#editor-dock > .dock-panel')].find((v) => drawn(v));
      return {
        dock: drawn(document.querySelector('#editor-dock')) && view ? view.getAttribute('aria-label') : null,
        ai: drawn(document.querySelector('#editor-ai')),
        pressed: [...document.querySelectorAll('.rail-right [aria-pressed="true"]')].map((b) => b.getAttribute('aria-label'))
      };
    })()`);
  /** The pressed buttons match what the window shows, and are these. */
  const expectShown = async (want: { dock: string | null; ai: boolean }) => {
    const s = await shown();
    expect({ dock: s.dock, ai: s.ai }).toEqual(want);
    expect(s.pressed).toEqual([...(want.ai ? ['AI'] : []), ...(want.dock ? [want.dock] : [])]);
  };
  const route = (call: string) => page!.evaluate(`window.__routes.${call}`);
  const focused = () => page!.evaluate<string>(`(() => { const a = document.activeElement; return a?.getAttribute('aria-label') || a?.id || a?.className || ''; })()`);
  const tip = () => page!.locator('.tip');

  it('stands at the window’s right edge, the left rail’s match, with AI over a rule and the right panel’s two views', async () => {
    await open(1440);
    expect(await names()).toEqual(['AI', 'Inspector', 'Site styles']);
    expect(await page!.locator('.rail-right > *').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label') ?? el.getAttribute('role')))).toEqual(['Assistant', 'separator', 'Right panel']);
    const [right, left] = await Promise.all([page!.locator('.rail-right').boundingBox(), page!.locator('.rail:not(.rail-right)').boundingBox()]);
    expect(right!.x + right!.width).toBe(1440);
    expect(right!.width).toBe(left!.width);
    expect([right!.y, right!.height]).toEqual([left!.y, left!.height]);
    // The buttons are the left rail's size, the first level with the left rail's first.
    const [a, p] = await Promise.all([item('AI').boundingBox(), page!.locator('.rail:not(.rail-right) [data-rail="pages"]').boundingBox()]);
    expect([a!.width, a!.height, a!.y]).toEqual([p!.width, p!.height, p!.y]);
    // The panels sit between the canvas and the rail: the right panel ends where the rail starts.
    const dock = await page!.locator('#editor-dock').boundingBox();
    expect(dock!.x + dock!.width).toBe(right!.x);
    await expectShown({ dock: 'Inspector', ai: false });
    // The right panel has no tabs, and the AI column no close button: each panel has the one header.
    expect(await page!.locator('#editor-dock [role="tab"], #editor-dock [role="tablist"]').count()).toBe(0);
    expect(await page!.locator('#editor-ai').getByRole('button', { name: 'Hide AI' }).count()).toBe(0);
  });

  it('shows and hides each panel from its button, the rail staying and pressing what shows, at 1728px', async () => {
    await open(1728);
    await item('Inspector').click();
    await expectShown({ dock: null, ai: false });
    expect(await names()).toEqual(['AI', 'Inspector', 'Site styles']);
    await item('Inspector').click();
    await expectShown({ dock: 'Inspector', ai: false });
    await item('Site styles').click();
    await expectShown({ dock: 'Site styles', ai: false });
    await item('Site styles').click();
    await expectShown({ dock: null, ai: false });
    expect(await page!.evaluate(`window.__store.getState().rightTab`)).toBe('styles');
    await item('AI').click();
    await expectShown({ dock: null, ai: true });
    // Room for both: the Inspector shows beside the AI.
    await item('Inspector').click();
    await expectShown({ dock: 'Inspector', ai: true });
    await item('AI').click();
    await expectShown({ dock: 'Inspector', ai: false });
  });

  it('shows one right-side panel at a time at 1440px, the one pressed taking the other’s place', async () => {
    await open(1440);
    await item('AI').click();
    await expectShown({ dock: null, ai: true });
    await item('Site styles').click();
    await expectShown({ dock: 'Site styles', ai: false });
    await item('AI').click();
    await expectShown({ dock: null, ai: true });
    // Hiding the AI gives back the panel it put away.
    await item('AI').click();
    await expectShown({ dock: 'Site styles', ai: false });
  });

  it('is one Tab stop, the arrows, Home and End moving between its buttons without pressing them', async () => {
    await open(1440);
    const stops = () => page!.locator('.rail-right [tabindex="0"]').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
    // The shown view's button, short of one focused since.
    expect(await stops()).toEqual(['Inspector']);
    await item('Inspector').focus();
    for (const next of ['Site styles', 'AI', 'Inspector']) {
      await page!.keyboard.press('ArrowDown');
      expect(await focused()).toBe(next);
      expect(await stops()).toEqual([next]);
    }
    await page!.keyboard.press('ArrowUp');
    expect(await focused()).toBe('AI');
    await page!.keyboard.press('End');
    expect(await focused()).toBe('Site styles');
    await page!.keyboard.press('Home');
    expect(await focused()).toBe('AI');
    await expectShown({ dock: 'Inspector', ai: false });
    // Enter presses the focused one.
    await page!.keyboard.press('End');
    await page!.keyboard.press('Enter');
    await expectShown({ dock: 'Site styles', ai: false });
    expect(await focused()).toBe('Site styles');
  });

  it('names each button with the app tooltip, beside the rail, with its shortcut', async () => {
    await open(1440);
    expect(await page!.locator('.rail-right [title]').count()).toBe(0);
    for (const name of ['AI', 'Inspector', 'Site styles']) {
      await page!.mouse.move(700, 400, { steps: 3 });
      await expect.poll(() => tip().count()).toBe(0);
      await item(name).hover();
      await expect.poll(() => tip().count()).toBe(1);
      expect(await tip().innerText()).toContain(name);
      // On the canvas's side of the rail, level with the button.
      const [t, r, b] = await Promise.all([tip().boundingBox(), page!.locator('.rail-right').boundingBox(), item(name).boundingBox()]);
      expect(t!.x + t!.width).toBeLessThanOrEqual(r!.x - 2);
      expect(Math.abs(t!.y + t!.height / 2 - (b!.y + b!.height / 2))).toBeLessThan(2);
    }
    // Edit with AI's key on the AI, and the right panel's on the view it shows and hides.
    expect(await item('AI').getAttribute('aria-keyshortcuts')).toBe('Meta+J');
    expect(await item('Inspector').getAttribute('aria-keyshortcuts')).toBe('Meta+Shift+\\');
    expect(await item('Site styles').getAttribute('aria-keyshortcuts')).toBeNull();
    await item('Site styles').click();
    expect(await item('Site styles').getAttribute('aria-keyshortcuts')).toBe('Meta+Shift+\\');
    expect(await item('Inspector').getAttribute('aria-keyshortcuts')).toBeNull();
  });

  it('presses what the shortcuts and the View menu show and hide', async () => {
    await open(1440);
    await page!.locator('.canvas').focus();
    await page!.keyboard.press('Meta+Shift+Backslash');
    await expectShown({ dock: null, ai: false });
    await page!.keyboard.press('Meta+Shift+Backslash');
    await expectShown({ dock: 'Inspector', ai: false });
    await page!.locator('.canvas').focus();
    await page!.keyboard.press('Meta+j');
    await expectShown({ dock: null, ai: true });
    expect(await route(`runViewMenuAction('ai', 'w1')`)).toBe(true);
    await expectShown({ dock: 'Inspector', ai: false });
    expect(await route(`runViewMenuAction('right-panel', 'w1')`)).toBe(true);
    await expectShown({ dock: null, ai: false });
    expect(await route(`runViewMenuAction('right-panel', 'w1')`)).toBe(true);
    await expectShown({ dock: 'Inspector', ai: false });
  });

  it('is reached by Shift+F6 from outside the panes, and hands focus to its button when the panel hides around it', async () => {
    await open(1440);
    await page!.locator('.status-bar button').first().focus();
    await page!.keyboard.press('Shift+F6');
    expect(await focused()).toBe('Inspector');
    expect(await page!.evaluate(`!!document.activeElement?.closest('.rail-right')`)).toBe(true);
    // Back into the right panel, past the hidden AI column, then its shortcut hides it: focus goes to the view's rail button.
    await page!.keyboard.press('Shift+F6');
    expect(await page!.evaluate(`!!document.activeElement?.closest('#dock-panel-inspect')`)).toBe(true);
    await page!.keyboard.press('Meta+Shift+Backslash');
    await expect.poll(focused).toBe('Inspector');
    await expectShown({ dock: null, ai: false });
  });

  it('presses the Inspector for Inspect and for a link to an element, from Site styles or with the panel hidden', async () => {
    await open(1440);
    const ref = { owner: { kind: 'page', id: homeId }, instancePath: [], nodeId };
    await item('Site styles').click();
    await route(`inspectElement(${json(ref)})`);
    await expectShown({ dock: 'Inspector', ai: false });
    await item('Inspector').click();
    await expectShown({ dock: null, ai: false });
    // Project health's and the AI's results lead to an element the same way.
    await route(`openEditorDestination(${json({ kind: 'element', owner: ref.owner, nodeId })})`);
    await expectShown({ dock: 'Inspector', ai: false });
    // In place of the AI in a window without room for both.
    await item('AI').click();
    await route(`openEditorDestination(${json({ kind: 'element', owner: ref.owner, nodeId })})`);
    await expectShown({ dock: 'Inspector', ai: false });
  });

  it('presses Site styles for Get started’s colors link, a link to the site’s colors and the command menu', async () => {
    await open(1440);
    await route(`openSiteStyles()`);
    await expectShown({ dock: 'Site styles', ai: false });
    await item('Site styles').click();
    await route(`openEditorDestination(${json({ kind: 'colors', scheme: 'light' })})`);
    await expectShown({ dock: 'Site styles', ai: false });
    await item('Inspector').click();
    await expectShown({ dock: 'Inspector', ai: false });
    await page!.locator('.canvas').focus();
    await page!.keyboard.press('Meta+k');
    await page!.locator('.cmdk').waitFor();
    await page!.keyboard.type('Site styles');
    await page!.locator('.cmdk [role="option"]', { hasText: 'Site styles' }).first().click();
    await expectShown({ dock: 'Site styles', ai: false });
  });

  it('presses the AI for Ask AI about a selection, and keeps the run’s mark on it while it is hidden', async () => {
    await open(1440);
    const ref = { owner: { kind: 'page', id: homeId }, instancePath: [], nodeId };
    await route(`askAiAbout(${json(ref)})`);
    await expectShown({ dock: null, ai: true });
    expect(await page!.evaluate(`window.__store.getState().selection?.nodeId`)).toBe(nodeId);
    await item('AI').click();
    await expectShown({ dock: 'Inspector', ai: false });
    await page!.evaluate(`window.__store.setState({ runStatus: 'awaiting-input', runMode: 'edit', activeRunId: 'r1', runConversationId: 'c_1' })`);
    expect(await item('AI').getAttribute('aria-description')).toBe('AI: Waiting for your answer');
    expect(await item('AI').locator('.live.asking').count()).toBe(1);
    expect(await item('AI').getAttribute('aria-pressed')).toBe('false');
  });

  for (const [who, opts, want] of [
    ['a collaborator', { role: 'collaborator' }, ['AI', 'Inspector', 'Site styles']],
    ['a viewer', { role: 'viewer' }, ['Inspector', 'Site styles']],
    ['a copy editor', { role: 'copy-editor' }, ['Inspector']],
    ['Content mode', { content: true }, ['AI', 'Inspector']]
  ] as const)
    it(`offers ${who} only the panels it opens today`, async () => {
      await open(1440, opts);
      expect(await names()).toEqual(want);
      // A rule only between the AI and the right panel's views.
      expect(await page!.locator('.rail-right [role="separator"]').count()).toBe(want[0] === 'AI' ? 1 : 0);
      await expectShown({ dock: 'Inspector', ai: false });
      // Asked for some other way, a view the role or mode doesn't open never shows or presses.
      if (!want.includes('Site styles')) {
        await page!.evaluate(`window.__set({ rightTab: 'styles', dockOpen: true })`);
        await expectShown({ dock: 'Inspector', ai: false });
      }
      if (!want.includes('AI')) {
        await page!.evaluate(`window.__set({ aiOpen: true })`);
        await expectShown({ dock: 'Inspector', ai: false });
      } else {
        await item('AI').click();
        await expectShown({ dock: null, ai: true });
      }
    });
});
