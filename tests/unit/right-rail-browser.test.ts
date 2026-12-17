/**
 * The right rail (#2965), in the real editor with its own styles: at the window's right edge, the left rail's match, it
 * holds AI, a rule, then the Inspector and Site styles. Each button shows its panel in place of the one showing, and the
 * pressed one hides it, the rail staying (#3008); the pressed button is always what the window shows, whichever way a panel was opened: the rail, the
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
  '  snapshot: { state, revision: 1, workspaceKey: key, conflicts: [], recentExports: [], diagnostics: [], recoveryNotes: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }',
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
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'right-rail',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the editor did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
type Role = 'collaborator' | 'viewer' | 'copy-editor';
/** What the window shows on the right (every right panel view drawn), and what the rail presses. */
type Shown = { dock: string[]; ai: boolean; pressed: string[] };
/** An element as the page hands it to a test, which is typed without the DOM. */
type Drawn = { getAttribute: (name: string) => string | null };
const labelOf = (all: unknown[]) => (all as Drawn[]).map((el) => el.getAttribute('aria-label') ?? el.getAttribute('role'));

describe.skipIf(!browserInstalled)('the right rail (#2965)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const starter = createStarterState('business', 'Test Studio', false);
  const homeId = starter.site.homePageId;
  const nodeId = starter.pages[homeId].rootIds[0];
  const otherNodeId = starter.pages[homeId].rootIds[1];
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
      ? {
          phase: 'admitted',
          joinId: 'j1',
          relayUrl: 'https://relay.test',
          roomId: 'r1',
          displayName: 'Guest',
          hostConnected: true,
          reconnecting: false,
          guestId: 'g1',
          role: opts.role,
          projectName: 'Acme',
          guestExpiresAt: null,
          sessionExpiresAt: null,
          relayClockOffsetMs: 0,
          hostRuntime: 'ready',
          previewRevision: 1,
          previewUrl: null,
          previewProblem: null,
          tooLarge: false,
          participants: []
        }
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
  const names = () => page!.locator('.rail-right button').evaluateAll(labelOf);
  /** The view the right panel shows (by its drawn region), whether the AI column shows, and the pressed buttons. */
  const shown = () =>
    page!.evaluate<Shown>(`(() => {
      const drawn = (el) => !!el && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
      const views = drawn(document.querySelector('#editor-dock')) ? [...document.querySelectorAll('#editor-dock > .dock-panel')].filter((v) => drawn(v)) : [];
      return {
        dock: views.map((v) => v.getAttribute('aria-label')),
        ai: drawn(document.querySelector('#editor-ai')),
        pressed: [...document.querySelectorAll('.rail-right [aria-pressed="true"]')].map((b) => b.getAttribute('aria-label'))
      };
    })()`);
  /** The pressed buttons match what the window shows, and are these. */
  const expectShown = async (want: { dock: string | null; ai: boolean }) => {
    const s = await shown();
    expect({ dock: s.dock, ai: s.ai }).toEqual({ dock: want.dock ? [want.dock] : [], ai: want.ai });
    expect(s.pressed).toEqual([...(want.ai ? ['AI'] : []), ...(want.dock ? [want.dock] : [])]);
    // Each pressed button names the panel it shows.
    expect(
      await page!
        .locator('.rail-right [aria-pressed="true"]')
        .evaluateAll((all) => (all as Drawn[]).map((b) => b.getAttribute('aria-controls')))
    ).toEqual([...(want.ai ? ['editor-ai'] : []), ...(want.dock ? ['editor-dock'] : [])]);
    expect(await page!.locator('.rail-right [aria-pressed="false"][aria-controls]').count()).toBe(0);
  };
  const route = (call: string) => page!.evaluate(`window.__routes.${call}`);
  const focused = () =>
    page!.evaluate<string>(
      `(() => { const a = document.activeElement; return a?.getAttribute('aria-label') || a?.id || a?.className || ''; })()`
    );
  const tip = () => page!.locator('.tip');

  it('stands at the window’s right edge, the left rail’s match, with AI over a rule and the right panel’s two views', async () => {
    await open(1440);
    expect(await names()).toEqual(['AI', 'Inspector', 'Site styles']);
    expect(await page!.locator('.rail-right > *').evaluateAll(labelOf)).toEqual(['Assistant', 'separator', 'Right panel']);
    const [right, left] = await Promise.all([
      page!.locator('.rail-right').boundingBox(),
      page!.locator('.rail:not(.rail-right)').boundingBox()
    ]);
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
    await item('AI').click();
    await expectShown({ dock: null, ai: true });
    expect(await page!.locator('#editor-ai').getByRole('button', { name: 'Hide AI', includeHidden: true }).count()).toBe(0);
    expect(await page!.locator('#editor-ai .col-head').getByRole('heading', { name: 'AI', exact: true }).count()).toBe(1);
    // Every view names itself in the column's one head, the same 44px band (#2965): the Inspector and Site styles too.
    await item('Site styles').click();
    await expect
      .poll(() => page!.locator('#dock-panel-styles .col-head').getByRole('heading', { name: 'Site styles', exact: true }).isVisible())
      .toBe(true);
    const heads = await page!.evaluate<number[]>(
      `[...document.querySelectorAll('#editor-dock .dock-panel:not([hidden]) > .col-head, #editor-ai .col-head')].filter((h) => h.offsetParent).map((h) => h.getBoundingClientRect().height)`
    );
    expect(heads.length).toBeGreaterThan(0);
    for (const h of heads) expect(h).toBe(44);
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
    // However wide the window, the Inspector takes the AI's place (#3008), and the AI the Inspector's.
    await item('Inspector').click();
    await expectShown({ dock: 'Inspector', ai: false });
    await item('AI').click();
    await expectShown({ dock: null, ai: true });
  });

  it('shows one right-side panel at a time at 1440px, the one pressed taking the other’s place', async () => {
    await open(1440);
    await item('AI').click();
    await expectShown({ dock: null, ai: true });
    await item('Site styles').click();
    await expectShown({ dock: 'Site styles', ai: false });
    await item('AI').click();
    await expectShown({ dock: null, ai: true });
    // Hiding the AI brings nothing back in its place (#3008).
    await item('AI').click();
    await expectShown({ dock: null, ai: false });
  });

  it('is one Tab stop, the arrows, Home and End moving between its buttons without pressing them', async () => {
    await open(1440);
    const stops = () => page!.locator('.rail-right [tabindex="0"]').evaluateAll(labelOf);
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
    // One Tab stop: Tab leaves the rail from any button, and Shift+Tab comes back to the one last focused.
    await page!.keyboard.press('Tab');
    expect(await page!.evaluate(`!!document.activeElement?.closest('.rail-right')`)).toBe(false);
    await page!.keyboard.press('Shift+Tab');
    expect(await focused()).toBe('Site styles');
    await page!.keyboard.press('Shift+Tab');
    expect(await page!.evaluate(`!!document.activeElement?.closest('.rail-right')`)).toBe(false);
  });

  it('keeps focus on the rail when a role change takes away the focused button', async () => {
    await open(1440, { role: 'collaborator' });
    await item('Inspector').focus();
    await page!.keyboard.press('ArrowUp');
    expect(await focused()).toBe('AI');
    await page!.evaluate(`window.__store.setState({ remote: { ...window.__store.getState().remote, role: 'viewer' } })`);
    await expect.poll(names).toEqual(['Inspector', 'Site styles']);
    await expect.poll(() => page!.evaluate(`!!document.activeElement?.closest('.rail-right')`)).toBe(true);
    expect(await focused()).toBe('Inspector');
  });

  it('leaves focus where the author put it when a role change takes away a button they had left', async () => {
    await open(1440, { role: 'collaborator' });
    await item('AI').focus();
    // Left for nothing in particular (a click on blank space): the rail is not the author's place any more.
    await page!.evaluate(`document.activeElement.blur()`);
    await page!.evaluate(`window.__store.setState({ remote: { ...window.__store.getState().remote, role: 'viewer' } })`);
    await expect.poll(names).toEqual(['Inspector', 'Site styles']);
    await page!.waitForTimeout(100);
    expect(await page!.evaluate(`document.activeElement === document.body`)).toBe(true);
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
      // The open view's button also says that clicking it again hides the panel (#6810).
      expect((await tip().innerText()).includes('Click again to hide'), name).toBe(name === 'Inspector');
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
    // Hidden, the panel keeps its view, and the key brings that view back: its button keeps naming it.
    await item('Site styles').click();
    await expectShown({ dock: null, ai: false });
    expect(await item('Site styles').getAttribute('aria-keyshortcuts')).toBe('Meta+Shift+\\');
    // The tooltip shows the keys as well as the name.
    await page!.mouse.move(700, 400, { steps: 3 });
    await item('Site styles').hover();
    await expect.poll(() => tip().innerText()).toMatch(/Site styles[\s\S]*⇧[\s\S]*⌘[\s\S]*\\/);
    // Edit with AI's key hides the AI only from inside it: the shown AI's button doesn't offer it.
    await item('AI').click();
    expect(await item('AI').getAttribute('aria-keyshortcuts')).toBeNull();
    await item('AI').click();
    expect(await item('AI').getAttribute('aria-keyshortcuts')).toBe('Meta+J');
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
    await expectShown({ dock: null, ai: false });
    expect(await route(`runViewMenuAction('right-panel', 'w1')`)).toBe(true);
    await expectShown({ dock: 'Inspector', ai: false });
    expect(await route(`runViewMenuAction('right-panel', 'w1')`)).toBe(true);
    await expectShown({ dock: null, ai: false });
    // The AI chosen from the View menu takes the right panel's place.
    expect(await route(`runViewMenuAction('right-panel', 'w1')`)).toBe(true);
    expect(await route(`runViewMenuAction('ai', 'w1')`)).toBe(true);
    await expectShown({ dock: null, ai: true });
  });

  it('keeps the right side one width, and the canvas where it is, however a section is switched to (#3021)', async () => {
    await open(1440);
    const ref = { owner: { kind: 'page', id: homeId }, instancePath: [], nodeId };
    /** The canvas's edges and the right side's width: what a switch between sections must leave where it is. */
    const edges = () =>
      page!.evaluate<{ left: number; right: number; side: number }>(`(() => {
        const c = document.querySelector('.canvas').getBoundingClientRect();
        const w = (sel) => { const el = document.querySelector(sel); return el && el.getClientRects().length > 0 ? Math.round(el.getBoundingClientRect().width) : 0; };
        return { left: Math.round(c.left), right: Math.round(c.right), side: w('#editor-dock') || w('#editor-ai') };
      })()`);
    // Resized in Site styles.
    await item('Site styles').click();
    await expectShown({ dock: 'Site styles', ai: false });
    await page!.getByRole('separator', { name: 'Resize right panel' }).focus();
    for (let i = 0; i < 3; i++) await page!.keyboard.press('ArrowLeft');
    const at = await edges();
    expect(at.side).toBe(368);
    const ways: [string, () => Promise<unknown>, { dock: string | null; ai: boolean }][] = [
      ['the rail’s AI', () => item('AI').click(), { dock: null, ai: true }],
      ['the rail’s Inspector', () => item('Inspector').click(), { dock: 'Inspector', ai: false }],
      [
        'Cmd+J',
        async () => {
          await page!.locator('.canvas').focus();
          await page!.keyboard.press('Meta+j');
        },
        { dock: null, ai: true }
      ],
      ['Site styles by name', () => route('openSiteStyles()'), { dock: 'Site styles', ai: false }],
      ['the View menu’s AI', () => route(`runViewMenuAction('ai', 'w1')`), { dock: null, ai: true }],
      ['Inspect', () => route(`inspectElement(${json(ref)})`), { dock: 'Inspector', ai: false }],
      ['Ask AI about a selection', () => route(`askAiAbout(${json(ref)})`), { dock: null, ai: true }],
      [
        'a link to an element',
        () => route(`openEditorDestination(${json({ kind: 'element', owner: ref.owner, nodeId })})`),
        { dock: 'Inspector', ai: false }
      ],
      ['the View menu’s AI again', () => route(`runViewMenuAction('ai', 'w1')`), { dock: null, ai: true }],
      ['the View menu’s right panel', () => route(`runViewMenuAction('right-panel', 'w1')`), { dock: 'Inspector', ai: false }]
    ];
    for (const [way, go, want] of ways) {
      await go();
      await expectShown(want);
      expect({ way, ...(await edges()) }).toEqual({ way, ...at });
    }
    expect(await page!.evaluate(`window.__store.getState().rightWidth`)).toBe(368);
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
    expect(
      await page!.evaluate(`document.activeElement?.closest('.rail-right') ? document.activeElement.getAttribute('data-rail') : null`)
    ).toBe('inspect');
    await expectShown({ dock: null, ai: false });
    // The same for Site styles: focus goes to its own button.
    await item('Site styles').click();
    await page!.locator('#dock-panel-styles .ss-section-row').first().focus();
    await page!.keyboard.press('Meta+Shift+Backslash');
    await expectShown({ dock: null, ai: false });
    await expect
      .poll(() =>
        page!.evaluate(`document.activeElement?.closest('.rail-right') ? document.activeElement.getAttribute('data-rail') : null`)
      )
      .toBe('styles');
  });

  it('hands focus to the AI’s rail button when the AI hides around it with nowhere it came from to go back to', async () => {
    await open(1440);
    await item('Inspector').click();
    await expectShown({ dock: null, ai: false });
    // Opened with nothing focused, so there is no opener to go back to, and no right panel to land in.
    await page!.evaluate(`document.activeElement?.blur(); window.__set({ aiOpen: true })`);
    await expectShown({ dock: null, ai: true });
    await page!.locator('#editor-ai .ai-column-title').focus();
    await page!.keyboard.press('Meta+j');
    await expectShown({ dock: null, ai: false });
    await expect
      .poll(() =>
        page!.evaluate(`document.activeElement?.closest('.rail-right') ? document.activeElement.getAttribute('data-rail') : null`)
      )
      .toBe('ai');
  });

  it('has no Sidebar, Right panel or AI button in the toolbar, whichever panels show, and the keys and the View menu still show and hide each (#2966)', async () => {
    await open(1440);
    const bar = () => page!.locator('.toolbar');
    for (const name of ['Sidebar', 'Right panel', 'AI'])
      expect(await bar().getByRole('button', { name, exact: true }).count(), name).toBe(0);
    await page!.locator('.canvas').focus();
    // The sidebar: its key and the View menu.
    expect(await page!.locator('#editor-sidebar').isVisible()).toBe(true);
    await page!.keyboard.press('Meta+Backslash');
    expect(await page!.evaluate(`window.__store.getState().leftTab`)).toBe(null);
    expect(await route(`runViewMenuAction('sidebar', 'w1')`)).toBe(true);
    expect(await page!.evaluate(`window.__store.getState().leftTab`)).toBe('pages');
    // The right panel and the AI.
    await page!.keyboard.press('Meta+Shift+Backslash');
    await expectShown({ dock: null, ai: false });
    await page!.keyboard.press('Meta+Shift+Backslash');
    await expectShown({ dock: 'Inspector', ai: false });
    await page!.keyboard.press('Meta+j');
    await expectShown({ dock: null, ai: true });
    expect(await route(`runViewMenuAction('ai', 'w1')`)).toBe(true);
    await expectShown({ dock: null, ai: false });
  });

  it('hides the sidebar with the mouse from inside a workspace, the workspace staying, and shows it again from its seam (#2966)', async () => {
    await open(1440);
    for (const list of ['seo', 'site'] as const) {
      await page!.evaluate(`window.__set({ leftTab: ${JSON.stringify(list)} })`);
      expect(await page!.evaluate(`window.__store.getState().workspace`)).toBe(list);
      expect(await page!.locator('#editor-sidebar').isVisible()).toBe(true);
      // The seam's grip opens the width menu, whose last choice hides the sidebar.
      await page!.getByRole('button', { name: 'Sidebar width' }).click();
      await page!.getByRole('menuitem', { name: 'Hide sidebar' }).click();
      expect(await page!.evaluate(`[window.__store.getState().leftTab, window.__store.getState().workspace]`)).toEqual([null, list]);
      expect(await page!.locator('#editor-sidebar').isVisible()).toBe(false);
      // The seam stays at the edge, and Enter on it brings the workspace's own list back.
      await expect.poll(() => page!.evaluate(`document.activeElement?.getAttribute('aria-label')`)).toBe('Resize sidebar');
      await page!.keyboard.press('Enter');
      expect(await page!.evaluate(`[window.__store.getState().leftTab, window.__store.getState().workspace]`)).toEqual([list, list]);
    }
  });

  it('hands focus to the left rail’s matching button when the sidebar hides around it, and to the right rail’s when the panels do (#2966)', async () => {
    await open(1440);
    await page!.locator('#editor-sidebar [tabindex], #editor-sidebar button, #editor-sidebar input').first().focus();
    expect(await page!.evaluate(`!!document.activeElement?.closest('#editor-sidebar')`)).toBe(true);
    await page!.keyboard.press('Meta+Backslash');
    await expect
      .poll(() =>
        page!.evaluate(
          `document.activeElement?.closest('.rail:not(.rail-right)') ? document.activeElement.getAttribute('aria-label') : null`
        )
      )
      .toBe('Pages');
    // The AI hides around focus in its column: the AI's own rail button takes it, never a button in the toolbar.
    await item('AI').click();
    await page!.locator('#editor-ai .ai-column-title').focus();
    await page!.keyboard.press('Meta+j');
    await expect
      .poll(() =>
        page!.evaluate(`document.activeElement?.closest('.rail-right') ? document.activeElement.getAttribute('data-rail') : null`)
      )
      .toBe('ai');
    expect(await page!.evaluate(`!!document.activeElement?.closest('.toolbar')`)).toBe(false);
  });

  it('visits the right panel with F6 when its view has nothing to press, beside the SEO view', async () => {
    await open(1440);
    await page!.evaluate(`window.__set({ leftTab: 'seo' })`);
    await expectShown({ dock: null, ai: false });
    await item('Inspector').click();
    await expectShown({ dock: 'Inspector', ai: false });
    await expect.poll(() => page!.locator('#editor-dock .insp-workspace-note').innerText()).toBe('Nothing to inspect in the SEO view.');
    // Back from the right rail, F6 lands in the Inspector rather than passing it over.
    await item('Inspector').focus();
    await page!.keyboard.press('Shift+F6');
    expect(await page!.evaluate(`!!document.activeElement?.matches('#dock-panel-inspect .insp-workspace-note')`)).toBe(true);
    // The view itself never takes focus, so a click on blank space in it takes nothing from a selection on the page.
    expect(await page!.locator('#editor-dock > .dock-panel[tabindex]').count()).toBe(0);
  });

  it('presses the Inspector for Inspect and for a link to an element, from Site styles or with the panel hidden', async () => {
    await open(1440);
    const ref = { owner: { kind: 'page', id: homeId }, instancePath: [], nodeId };
    // From a hidden right panel, then from Site styles.
    await item('Inspector').click();
    await route(`inspectElement(${json(ref)})`);
    await expectShown({ dock: 'Inspector', ai: false });
    await item('Site styles').click();
    await route(`inspectElement(${json(ref)})`);
    await expectShown({ dock: 'Inspector', ai: false });
    await item('Inspector').click();
    await expectShown({ dock: null, ai: false });
    // Project health's and the AI's results lead to an element the same way.
    await route(`openEditorDestination(${json({ kind: 'element', owner: ref.owner, nodeId })})`);
    await expectShown({ dock: 'Inspector', ai: false });
    // In place of the AI in a window without room for both, and to another element than the one selected.
    await item('AI').click();
    await route(`openEditorDestination(${json({ kind: 'element', owner: ref.owner, nodeId: otherNodeId })})`);
    await expectShown({ dock: 'Inspector', ai: false });
    await expect.poll(() => page!.evaluate(`window.__store.getState().selection?.nodeId`)).toBe(otherNodeId);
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
    await expectShown({ dock: null, ai: false });
    await page!.evaluate(
      `window.__store.setState({ runStatus: 'awaiting-input', runMode: 'edit', activeRunId: 'r1', runConversationId: 'c_1' })`
    );
    // The button's name stays "AI"; the phase is its description.
    expect(await item('AI').getAttribute('aria-description')).toBe('Waiting for your answer');
    expect(await item('AI').getAttribute('data-run')).toBe('asking');
    // Waiting: the sparkle stays, with a question bubble in its corner, never a dot that reads as an unread badge.
    expect(await item('AI').locator('svg.ai-run-ask').count()).toBe(1);
    expect(await item('AI').locator('.ai-run-mark').count()).toBe(0);
    expect(await item('AI').getAttribute('aria-pressed')).toBe('false');
    expect(await page!.evaluate(`getComputedStyle(document.querySelector('.rail-right .rail-ai .ai-run-ask')).position`)).toBe('absolute');
    await page!.evaluate(`window.__store.setState({ runStatus: 'running' })`);
    expect(await item('AI').getAttribute('data-run')).toBe('working');
    // Working: an open arc in the same corner, turning.
    const arc = await page!.evaluate<{ position: string; width: string; right: string }>(`(() => {
      const cs = getComputedStyle(document.querySelector('.rail-right .rail-ai .ai-run-mark'));
      return { position: cs.position, width: cs.width, right: cs.borderRightColor };
    })()`);
    expect(arc.position).toBe('absolute');
    expect(arc.width).toBe('12px');
    expect(arc.right).toBe('rgba(0, 0, 0, 0)');
    // The canvas's AI notice (`.canvas-notice.ai-run`) keeps its card and stays still: the mark's turning arc is its own
    // class, never one the notice carries, or the whole card would turn with it (checked with motion allowed, since this
    // window reduces it).
    await page!.emulateMedia({ reducedMotion: 'no-preference' });
    const notice = await page!.evaluate<{ animation: string; height: string }>(`(() => {
      const cs = getComputedStyle(document.querySelector('.canvas .canvas-notice.ai-run'));
      return { animation: cs.animationName, height: cs.height };
    })()`);
    await page!.emulateMedia({ reducedMotion: 'reduce' });
    expect(notice.animation).toBe('none');
    expect(notice.height).not.toBe('10px');
    expect(await item('AI').locator('svg.ai-run-ask').count()).toBe(0);
    await page!.evaluate(`window.__store.setState({ runStatus: null, activeRunId: null })`);
    expect(await item('AI').locator('.ai-run-mark').count()).toBe(0);
    expect(await item('AI').getAttribute('data-run')).toBeNull();
  });

  it('presses the AI for the command menu’s AI chat, from a hidden AI column', async () => {
    await open(1440);
    await page!.locator('.canvas').focus();
    await page!.keyboard.press('Meta+k');
    await page!.locator('.cmdk').waitFor();
    await page!.keyboard.type('AI chat');
    await page!
      .locator('.cmdk [role="option"]', { hasText: /AI chat/ })
      .first()
      .click();
    await expectShown({ dock: null, ai: true });
  });

  it('takes Site styles off the rail and out of the right panel when Content mode turns on while it shows', async () => {
    await open(1440);
    await item('Site styles').click();
    await expectShown({ dock: 'Site styles', ai: false });
    await page!.evaluate(
      `(() => { const s = window.__store.getState(); window.__store.setState({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, manifest: { ...s.snapshot.state.manifest, editingMode: 'content' } } } }); })()`
    );
    await expect.poll(names).toEqual(['AI', 'Inspector']);
    await expectShown({ dock: 'Inspector', ai: false });
    expect(await page!.locator('#dock-panel-styles').count()).toBe(0);
  });

  it('leaves a collection’s layout and what was selected in it when Content mode turns on (#5296)', async () => {
    await open(1440);
    // A layout open with one of its elements selected, as editing it leaves them.
    await page!.evaluate(
      `window.__set({ templateMode: { collectionId: 'posts', entryId: null }, selection: { owner: { kind: 'template', id: 'posts' }, instancePath: [], nodeId: 'n1' } })`
    );
    await page!.evaluate(
      `(() => { const s = window.__store.getState(); window.__store.setState({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, manifest: { ...s.snapshot.state.manifest, editingMode: 'content' } } } }); })()`
    );
    await expect.poll(() => page!.evaluate('window.__store.getState().templateMode')).toBeNull();
    expect(await page!.evaluate('window.__store.getState().selection')).toBeNull();
  });

  const offers: [string, { role?: Role; content?: boolean }, readonly string[]][] = [
    ['a collaborator', { role: 'collaborator' }, ['AI', 'Inspector', 'Site styles']],
    ['a viewer', { role: 'viewer' }, ['Inspector', 'Site styles']],
    ['a copy editor', { role: 'copy-editor' }, ['Inspector']],
    ['Content mode', { content: true }, ['AI', 'Inspector']]
  ];
  for (const [who, opts, want] of offers)
    it(`offers ${who} only the panels it opens today`, async () => {
      await open(1440, opts);
      expect(await names()).toEqual(want);
      // A rule only between the AI and the right panel's views.
      expect(await page!.locator('.rail-right [role="separator"]').count()).toBe(want[0] === 'AI' ? 1 : 0);
      await expectShown({ dock: 'Inspector', ai: false });
      // The right panel holds only the views offered.
      expect(await page!.locator('#editor-dock > .dock-panel').evaluateAll(labelOf)).toEqual(want.filter((n) => n !== 'AI'));
      // Asked for some other way, a view the role or mode doesn't open never shows or presses.
      if (!want.includes('Site styles')) {
        await page!.evaluate(`window.__set({ rightTab: 'styles', dockOpen: true })`);
        await expectShown({ dock: 'Inspector', ai: false });
      }
      if (!want.includes('AI')) {
        await page!.evaluate(`window.__set({ aiOpen: true })`);
        // Refused, the AI leaves the right panel showing in the place it would have taken (#3008).
        await expect.poll(() => page!.evaluate(`window.__store.getState().aiOpen`)).toBe(false);
        await expectShown({ dock: 'Inspector', ai: false });
      } else {
        await item('AI').click();
        await expectShown({ dock: null, ai: true });
      }
    });
});
