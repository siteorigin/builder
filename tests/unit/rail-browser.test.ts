/**
 * The left rail (#2893), in a real browser with the editor's stylesheets: two named groups, the page tools over the
 * workspaces; the selected item is what the window shows; no button acts on the right panel; the whole rail is one
 * Tab stop; and each button is named by the app's tooltip, beside the rail (#2961).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://rail.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// The rail as the editor draws it (src/renderer/src/Editor.tsx), with the views a given opening offers.
const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Rail } from ${renderer('panels/Rail')};`,
  `import { offeredTabs } from ${renderer('panels/LeftTabs')};`,
  `import { remoteLeftTabs } from ${renderer('lib/remote-session')};`,
  `import { activeWorkspace } from ${renderer('lib/workspace')};`,
  `import { followSmallWindowEdits } from ${renderer('lib/small-window-pages')};`,
  `import { useStore, setState } from ${renderer('store')};`,
  'const root = createRoot(document.getElementById("root"));',
  "window.offer = (role, contentOn) => flushSync(() => root.render(h('div', { className: 'workspace', style: { height: '100vh' } }, h(Rail, { tabs: offeredTabs(role ? remoteLeftTabs(role) : null, contentOn) }), h('button', { id: 'after' }, 'After the rail'))));",
  // For a new rail in each test: one kept would remember which button was last focused.
  'window.unmount = () => flushSync(() => root.render(null));',
  // A small window's rule for the Pages list, with the editor's return to Edit after a preview (Editor.tsx, on
  // postView) selecting again what was selected.
  'window.reselectAfterPreview = () => { const stop = followSmallWindowEdits(); const off = useStore.subscribe((s, prev) => { if (prev.postView === "preview" && s.postView === "write") useStore.setState({ mode: "edit", selection: { owner: { kind: "page", id: "pg_home" }, nodeId: "n_hero" } }); }); window.stopReselect = () => { stop(); off(); }; };',
  'window.show = (patch) => flushSync(() => setState(patch));',
  'window.read = () => { const s = useStore.getState(); return { leftTab: s.leftTab, workspace: s.workspace, dockOpen: s.dockOpen, rightTab: s.rightTab, mode: s.mode, postView: s.postView, centre: activeWorkspace(s) }; };'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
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
        name: 'rail',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: '\0entry',
        output: { format: 'iife', codeSplitting: false }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the rail did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

interface Shown {
  leftTab: string | null;
  workspace: string | null;
  dockOpen: boolean;
  rightTab: string;
  mode: string;
  postView: string;
  centre: string | null;
}

const TOOLS = ['Pages', 'Layers', 'Insert', 'Components', 'Assets'];
// Site settings (#2894) is a workspace too, a viewer's and a collaborator's as Site details in Site styles was.
const WORKSPACES = ['Content', 'SEO', 'Site settings'];
const spring = { collectionId: 'posts', entryId: 'en_spring' };

/** An element as the page hands it to a test, which is typed without the DOM. */
type Drawn = { getAttribute: (name: string) => string | null };
const labelOf = (all: unknown[]) => (all as Drawn[]).map((el) => el.getAttribute('aria-label') ?? el.getAttribute('role'));

describe.skipIf(!browserInstalled)('the left rail', () => {
  let browser: Browser;
  let page: Page;
  const errors: string[] = [];

  beforeAll(async () => {
    const [{ script, styles }] = await Promise.all([bundle(), chromium.launch().then((b) => (browser = b))]);
    page = await browser.newPage({ viewport: { width: 1600, height: 700 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html><head><style>${styles}</style></head><body><div id="root"></div></body></html>`
      })
    );
    await page.goto(SITE);
    await page.addScriptTag({ content: BRIDGE });
    await page.addScriptTag({ content: script });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  afterEach(() => {
    expect(errors).toEqual([]);
  });

  const offer = (role: string | null = null, contentOn = false) =>
    page.evaluate(([r, c]) => (globalThis as never as { offer: (r: unknown, c: unknown) => void }).offer(r, c), [role, contentOn] as const);
  const show = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as never as { show: (p: unknown) => void }).show(p), patch);
  const read = () => page.evaluate(() => (globalThis as never as { read: () => Shown }).read());
  const item = (name: string) => page.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
  const group = (name: string) => page.getByRole('group', { name, exact: true });
  const names = (g: string) => group(g).getByRole('button').evaluateAll(labelOf);
  const pressed = () => page.locator('.rail [aria-pressed="true"]').evaluateAll(labelOf);

  beforeEach(async () => {
    await show({ screen: 'editor', mode: 'edit', post: null, postView: 'write', leftTab: 'pages', dockOpen: true, rightTab: 'inspect' });
    await page.evaluate(() => (globalThis as never as { unmount: () => void }).unmount());
    await offer();
  });

  it('has the page tools over a rule and the workspaces, each a named group, and nothing for Site styles', async () => {
    expect(await names('Page tools')).toEqual(TOOLS);
    expect(await names('Workspaces')).toEqual(WORKSPACES);
    expect(await page.locator('.rail > *').evaluateAll(labelOf)).toEqual(['Page tools', 'separator', 'Workspaces']);
    expect(await page.locator('.rail button').count()).toBe(TOOLS.length + WORKSPACES.length);
    expect(await item('Site styles').count()).toBe(0);
    // Drawn one under another, the rule between the groups.
    const [tools, rule, spaces] = await Promise.all([
      group('Page tools').boundingBox(),
      page.getByRole('separator').boundingBox(),
      group('Workspaces').boundingBox()
    ]);
    expect(rule!.y).toBeGreaterThanOrEqual(tools!.y + tools!.height);
    expect(spaces!.y).toBeGreaterThanOrEqual(rule!.y + rule!.height);
  });

  it('is the editor’s rail, handed the views the opening offers', () => {
    const editor = readFileSync('src/renderer/src/Editor.tsx', 'utf8');
    expect(editor).toContain('const leftTabs = offeredTabs(guestRules ? remoteLeft : null, contentOn);');
    expect(editor).toContain('<Rail tabs={leftTabs} />');
    expect(editor).not.toContain('data-rail="styles"');
  });

  it.each([
    // A viewer and a collaborator browse Components read-only (#3472); a copy editor has no design view.
    ['a viewer', 'viewer', false, ['Pages', 'Layers', 'Insert', 'Components'], ['Site settings']],
    ['a collaborator', 'collaborator', false, ['Pages', 'Layers', 'Insert', 'Components'], WORKSPACES],
    ['a copy editor', 'copy-editor', false, ['Pages', 'Layers'], ['Content', 'SEO']],
    // Site settings stays in Content mode, with only its Project group (#2897).
    // Components (#3469) is a design view Content mode leaves out with Insert.
    ['Content mode', null, true, ['Pages', 'Layers', 'Assets'], WORKSPACES]
  ] as const)('keeps what %s has today, in its group', async (_who, role, contentOn, tools, spaces) => {
    await offer(role, contentOn);
    expect(await names('Page tools')).toEqual(tools);
    if (spaces.length) expect(await names('Workspaces')).toEqual(spaces);
    else expect(await group('Workspaces').count()).toBe(0);
    // A rule only between two groups.
    expect(await page.getByRole('separator').count()).toBe(spaces.length ? 1 : 0);
  });

  it.each([
    ['SEO', { leftTab: 'seo' }, 'seo'],
    ['Content', { leftTab: 'posts' }, 'write'],
    ['Content', { leftTab: 'posts', post: spring }, 'write'],
    ['Content', { leftTab: 'posts', post: spring, postView: 'preview', mode: 'preview' }, 'preview']
  ] as const)('selects %s while its workspace is open, with its list showing or hidden', async (name, patch, centre) => {
    await show(patch);
    expect(await read()).toMatchObject({ centre });
    expect(await pressed()).toEqual([name]);
    expect(await item(name).getAttribute('aria-controls')).toBe('editor-sidebar');
    await show({ leftTab: null });
    expect(await read()).toMatchObject({ centre, leftTab: null });
    expect(await pressed()).toEqual([name]);
    // Nothing is beside the page, so the item controls nothing, and pressing it brings its list back.
    expect(await item(name).getAttribute('aria-controls')).toBeNull();
    await item(name).click();
    expect(await read()).toMatchObject({ centre, leftTab: name === 'SEO' ? 'seo' : 'posts' });
    expect(await pressed()).toEqual([name]);
  });

  // A post's preview stays on the canvas past its list (lib/posts postWorkspace), so a page tool has to end it. The
  // editor goes back to Edit and the edited page as it does after Back to writing (Editor.tsx, on postView).
  it.each(TOOLS)('ends a post’s preview when %s is chosen, from its list, its hidden list or the SEO view over it', async (tool) => {
    for (const from of [{ leftTab: 'posts' }, { leftTab: null }, { leftTab: 'seo' }]) {
      await show({ leftTab: 'posts', post: spring, postView: 'preview', mode: 'preview' });
      await show(from);
      await item(tool).click();
      expect(await read()).toMatchObject({
        leftTab: tool.toLowerCase(),
        workspace: null,
        postView: 'write',
        centre: null,
        dockOpen: true,
        rightTab: 'inspect'
      });
      expect(await pressed()).toEqual([tool]);
    }
  });

  it('ends a post’s preview when Content is left by its own button', async () => {
    await show({ leftTab: 'posts', post: spring, postView: 'preview', mode: 'preview' });
    await item('Content').click();
    expect(await read()).toMatchObject({
      leftTab: null,
      workspace: null,
      postView: 'write',
      centre: null,
      dockOpen: true,
      rightTab: 'inspect'
    });
    expect(await pressed()).toEqual([]);
  });

  it('keeps the Pages list it is asked for in a small window, where the return from a preview selects something', async () => {
    await page.setViewportSize({ width: 1200, height: 700 });
    try {
      await show({ leftTab: 'posts', post: spring, postView: 'preview', mode: 'preview', selection: null });
      await page.evaluate(() => (globalThis as never as { reselectAfterPreview: () => void }).reselectAfterPreview());
      await item('Pages').click();
      expect(await read()).toMatchObject({ leftTab: 'pages', mode: 'edit', centre: null });
      expect(await pressed()).toEqual(['Pages']);
    } finally {
      await page.evaluate(() => (globalThis as never as { stopReselect: () => void }).stopReselect());
      await page.setViewportSize({ width: 1600, height: 700 });
    }
  });

  it('keeps Content selected, and nothing else, while a post’s preview shows beside another list, which its button then takes over', async () => {
    // As an opening that names a list leaves it (the page outline, say), with the preview still on the canvas.
    await show({ leftTab: 'posts', post: spring, postView: 'preview', mode: 'preview' });
    await show({ leftTab: 'layers' });
    expect(await pressed()).toEqual(['Content']);
    await item('Layers').click();
    expect(await read()).toMatchObject({ leftTab: 'layers', centre: null });
    expect(await pressed()).toEqual(['Layers']);
  });

  it('brings a post’s preview back, with Content selected, when the SEO view over it is left by its own button', async () => {
    await show({ leftTab: 'posts', post: spring, postView: 'preview', mode: 'preview' });
    await item('SEO').click();
    expect(await pressed()).toEqual(['SEO']);
    await item('SEO').click();
    expect(await read()).toMatchObject({ workspace: null, centre: 'preview' });
    expect(await pressed()).toEqual(['Content']);
  });

  it.each(['edit', 'preview'])('selects a page tool only while its list is open, in %s', async (mode) => {
    await show({ mode });
    await item('Layers').click();
    expect(await pressed()).toEqual(['Layers']);
    await item('Layers').click();
    expect(await read()).toMatchObject({ leftTab: null, workspace: null, mode });
    expect(await pressed()).toEqual([]);
  });

  it.each(TOOLS)('brings the page canvas back from either workspace when %s is chosen, its list hidden or not', async (tool) => {
    for (const [from, post] of [
      ['posts', null],
      ['posts', spring],
      ['seo', null]
    ] as const) {
      for (const hidden of [false, true]) {
        await show({ leftTab: from, post });
        if (hidden) await show({ leftTab: null });
        await item(tool).click();
        expect(await read()).toMatchObject({ leftTab: tool.toLowerCase(), workspace: null, centre: null });
        expect(await pressed()).toEqual([tool]);
      }
    }
  });

  it('never turns the right panel, and opens or closes it only as a workspace steps it aside and back', async () => {
    for (const dockOpen of [true, false]) {
      for (const rightTab of ['chat', 'inspect', 'styles']) {
        await show({ leftTab: null, dockOpen, rightTab });
        // Each twice: the second press hides what the first opened. The SEO view's and Site settings' first press puts
        // the panel aside for them (#2899), and the second, leaving, brings it back as it was. Content keeps it: the
        // writer's details are in it (#5309).
        for (const name of [...TOOLS, ...WORKSPACES]) {
          for (let press = 0; press < 2; press++) {
            await item(name).click();
            const aside = WORKSPACES.includes(name) && name !== 'Content' && press === 0;
            expect(await read(), `${name} press ${press + 1} with the panel ${dockOpen ? 'open' : 'closed'} on ${rightTab}`).toMatchObject({
              dockOpen: dockOpen && !aside,
              rightTab
            });
          }
        }
      }
    }
  });

  it('hands a one-panel window its room without turning the right panel to another view', async () => {
    await page.setViewportSize({ width: 800, height: 700 });
    try {
      for (const name of [...TOOLS, ...WORKSPACES]) {
        for (const rightTab of ['chat', 'inspect', 'styles']) {
          await show({ leftTab: null, dockOpen: true, rightTab });
          await item(name).click();
          // The window has room for one side panel (store setState), which is the layout's doing; its view is kept.
          expect(await read(), name).toMatchObject({ dockOpen: false, rightTab });
        }
      }
    } finally {
      await page.setViewportSize({ width: 1600, height: 700 });
    }
  });

  it('announces each group by name, with its buttons’ pressed states', async () => {
    await show({ leftTab: 'seo' });
    const spoken = await page.getByRole('toolbar', { name: 'Panels' }).ariaSnapshot();
    expect(spoken).toMatch(/group "Page tools":\s+- button "Pages"(?! \[pressed\])/);
    expect(spoken).toMatch(/group "Workspaces":\s+- button "Content"\s+- button "SEO" \[pressed\]/);
  });

  const stops = () => page.locator('.rail [tabindex="0"]').evaluateAll(labelOf);
  const focused = () => page.evaluate<string>('document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.id ?? ""');

  it('takes Tab at the selected workspace, and moves on from whichever button is focused', async () => {
    await show({ leftTab: 'seo' });
    await show({ leftTab: null });
    expect(await stops()).toEqual(['SEO']);
    await item('Assets').focus();
    expect(await stops()).toEqual(['Assets']);
    await page.keyboard.press('ArrowDown');
    expect(await focused()).toBe('Content');
  });

  it('is one Tab stop, with the arrows, Home and End moving through both groups', async () => {
    expect(await stops()).toEqual(['Pages']);
    await item('Pages').focus();
    for (const next of ['Layers', 'Insert', 'Components', 'Assets', 'Content', 'SEO', 'Site settings', 'Pages']) {
      await page.keyboard.press('ArrowDown');
      expect(await focused()).toBe(next);
      expect(await stops()).toEqual([next]);
    }
    await page.keyboard.press('ArrowUp');
    expect(await focused()).toBe('Site settings');
    await page.keyboard.press('Home');
    expect(await focused()).toBe('Pages');
    await page.keyboard.press('End');
    expect(await focused()).toBe('Site settings');
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('after');
  });
  it('leaves focus where it is on a modified arrow, Home or End (#4152)', async () => {
    await item('Layers').focus();
    for (const key of ['Shift+Meta+ArrowUp', 'Shift+Control+ArrowDown', 'Alt+ArrowDown', 'Shift+ArrowUp', 'Meta+Home', 'Control+End']) {
      await page.keyboard.press(key);
      expect(await focused(), key).toBe('Layers');
    }
  });
  const tip = () => page.locator('.tip');
  const tipText = () => tip().innerText();
  const awayFromRail = () => page.mouse.move(800, 400, { steps: 3 });

  it('names each button with the app tooltip, and no native title', async () => {
    expect(await page.locator('.rail [title]').count()).toBe(0);
    for (const name of [...TOOLS, ...WORKSPACES]) {
      await awayFromRail();
      await expect.poll(() => tip().count()).toBe(0);
      await item(name).hover();
      await expect.poll(() => tip().count()).toBe(1);
      // The open view's button (Pages) also says that pressing it again puts the sidebar away (#3113).
      expect(await tipText()).toBe(name === 'Pages' ? 'Pages\nPress again to hide' : name);
      // Beside the rail, past its edge, level with the button and on screen: Pages' two-line tip, level with a button at
      // the top of this page, would start above the window, so it is held at the tooltip's 8px collision padding.
      const [t, rail, b] = await Promise.all([tip().boundingBox(), page.locator('.rail').boundingBox(), item(name).boundingBox()]);
      expect(t!.x, name).toBeGreaterThanOrEqual(rail!.x + rail!.width + 2);
      expect(Math.abs(t!.y - Math.max(8, b!.y + b!.height / 2 - t!.height / 2)), name).toBeLessThan(2);
      expect(t!.y).toBeGreaterThanOrEqual(0);
    }
    // The name is the button's own, heard once.
    expect(await item('Layers').getAttribute('aria-describedby')).toBeNull();
    expect(await item('Layers').getAttribute('aria-description')).toBeNull();
  });

  it('hands the tooltip from one button to the next at once along the rail', async () => {
    await awayFromRail();
    await item('Pages').hover();
    await expect.poll(() => tip().count()).toBe(1);
    expect(await tip().getAttribute('data-state')).toBe('delayed-open');
    await item('Layers').hover();
    await expect.poll(tipText).toBe('Layers');
    // Without the hover delay.
    expect(await tip().getAttribute('data-state')).toBe('instant-open');
  });

  it('shows the focused button’s tooltip as the keyboard moves through the rail, and Escape closes only it', async () => {
    await awayFromRail();
    await page.locator('#after').focus();
    await page.keyboard.press('Shift+Tab');
    expect(await focused()).toBe('Pages');
    // Pages is the open view: pressing it again puts the sidebar away (#3113).
    await expect.poll(tipText).toBe('Pages\nPress again to hide');
    await page.keyboard.press('ArrowDown');
    await expect.poll(tipText).toBe('Layers');
    const before = await read();
    await page.keyboard.press('Escape');
    await expect.poll(() => tip().count()).toBe(0);
    expect(await focused()).toBe('Layers');
    expect(await read()).toEqual(before);
    // A press of the button shows nothing more.
    await page.keyboard.press('ArrowDown');
    await expect.poll(tipText).toBe('Insert');
    await page.keyboard.press('Enter');
    await expect.poll(() => tip().count()).toBe(0);
    expect(await read()).toMatchObject({ leftTab: 'insert' });
  });
});
