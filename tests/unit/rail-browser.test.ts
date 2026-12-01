/**
 * The left rail (#2893), in a real browser with the editor's stylesheets: two named groups, the page tools over the
 * workspaces; the selected item is what the window shows; no button acts on the right panel; and the whole rail is one
 * Tab stop.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
  `import { useStore, setState } from ${renderer('store')};`,
  'const root = createRoot(document.getElementById("root"));',
  "window.offer = (role, contentOn) => flushSync(() => root.render(h('div', { className: 'workspace', style: { height: '100vh' } }, h(Rail, { tabs: offeredTabs(role ? remoteLeftTabs(role) : null, contentOn) }), h('button', { id: 'after' }, 'After the rail'))));",
  // For a new rail in each test: one kept would remember which button was last focused.
  'window.unmount = () => flushSync(() => root.render(null));',
  'window.show = (patch) => flushSync(() => setState(patch));',
  'window.read = () => { const s = useStore.getState(); return { leftTab: s.leftTab, workspace: s.workspace, dockOpen: s.dockOpen, rightTab: s.rightTab, postView: s.postView, centre: activeWorkspace(s) }; };'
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
      alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)]))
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
  postView: string;
  centre: string | null;
}

const TOOLS = ['Pages', 'Layers', 'Insert', 'Assets'];
const WORKSPACES = ['Content', 'SEO'];
const spring = { collectionId: 'posts', entryId: 'en_spring' };

describe.skipIf(!browserInstalled)('the left rail', () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    const [{ script, styles }] = await Promise.all([bundle(), chromium.launch().then((b) => (browser = b))]);
    page = await browser.newPage({ viewport: { width: 1600, height: 700 } });
    await page.route(`${SITE}/**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><style>${styles}</style></head><body><div id="root"></div></body></html>` })
    );
    await page.goto(SITE);
    await page.addScriptTag({ content: BRIDGE });
    await page.addScriptTag({ content: script });
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  const offer = (role: string | null = null, contentOn = false) => page.evaluate(([r, c]) => (window as never as { offer: (r: unknown, c: unknown) => void }).offer(r, c), [role, contentOn] as const);
  const show = (patch: Record<string, unknown>) => page.evaluate((p) => (window as never as { show: (p: unknown) => void }).show(p), patch);
  const read = () => page.evaluate(() => (window as never as { read: () => Shown }).read());
  const item = (name: string) => page.getByRole('toolbar', { name: 'Panels' }).getByRole('button', { name, exact: true });
  const group = (name: string) => page.getByRole('group', { name, exact: true });
  const names = (g: string) => group(g).getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
  const pressed = () => page.locator('.rail [aria-pressed="true"]').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));

  beforeEach(async () => {
    await show({ screen: 'editor', mode: 'edit', post: null, postView: 'write', leftTab: 'pages', dockOpen: true, rightTab: 'inspect' });
    await page.evaluate(() => (window as never as { unmount: () => void }).unmount());
    await offer();
  });

  it('has the page tools over a rule and the workspaces, each a named group, and nothing for Site styles', async () => {
    expect(await names('Page tools')).toEqual(TOOLS);
    expect(await names('Workspaces')).toEqual(WORKSPACES);
    expect(await page.locator('.rail > *').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label') ?? el.getAttribute('role')))).toEqual(['Page tools', 'separator', 'Workspaces']);
    expect(await page.locator('.rail button').count()).toBe(TOOLS.length + WORKSPACES.length);
    expect(await item('Site styles').count()).toBe(0);
    // Drawn one under another, the rule between the groups.
    const [tools, rule, spaces] = await Promise.all([group('Page tools').boundingBox(), page.getByRole('separator').boundingBox(), group('Workspaces').boundingBox()]);
    expect(rule!.y).toBeGreaterThanOrEqual(tools!.y + tools!.height);
    expect(spaces!.y).toBeGreaterThanOrEqual(rule!.y + rule!.height);
  });

  it.each([
    ['a viewer', 'viewer', false, ['Pages', 'Layers', 'Insert'], []],
    ['a collaborator', 'collaborator', false, ['Pages', 'Layers', 'Insert'], WORKSPACES],
    ['a copy editor', 'copy-editor', false, ['Pages', 'Layers'], WORKSPACES],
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
      expect(await read()).toMatchObject({ leftTab: tool.toLowerCase(), workspace: null, postView: 'write', centre: null });
      expect(await pressed()).toEqual([tool]);
    }
  });

  it('ends a post’s preview when Content is left by its own button', async () => {
    await show({ leftTab: 'posts', post: spring, postView: 'preview', mode: 'preview' });
    await item('Content').click();
    expect(await read()).toMatchObject({ leftTab: null, workspace: null, postView: 'write', centre: null });
    expect(await pressed()).toEqual([]);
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

  it('selects a page tool only while its list is open', async () => {
    await item('Layers').click();
    expect(await pressed()).toEqual(['Layers']);
    await item('Layers').click();
    expect(await read()).toMatchObject({ leftTab: null, workspace: null });
    expect(await pressed()).toEqual([]);
  });

  it.each(TOOLS)('brings the page canvas back from either workspace when %s is chosen, its list hidden or not', async (tool) => {
    for (const from of ['posts', 'seo']) {
      for (const hidden of [false, true]) {
        await show({ leftTab: from });
        if (hidden) await show({ leftTab: null });
        await item(tool).click();
        expect(await read()).toMatchObject({ leftTab: tool.toLowerCase(), workspace: null, centre: null });
        expect(await pressed()).toEqual([tool]);
      }
    }
  });

  it('never opens, closes or turns the right panel, whichever button is pressed', async () => {
    for (const dockOpen of [true, false]) {
      for (const rightTab of ['chat', 'inspect', 'styles', 'project']) {
        await show({ leftTab: 'pages', dockOpen, rightTab });
        // Each twice: the second press hides what the first opened.
        for (const name of [...TOOLS, ...WORKSPACES]) {
          for (let press = 0; press < 2; press++) {
            await item(name).click();
            expect(await read(), `${name} with the panel ${dockOpen ? 'open' : 'closed'} on ${rightTab}`).toMatchObject({ dockOpen, rightTab });
          }
        }
      }
    }
  });

  it('hands a one-panel window its room without turning the right panel to another view', async () => {
    await page.setViewportSize({ width: 800, height: 700 });
    try {
      for (const name of [...TOOLS, ...WORKSPACES]) {
        await show({ leftTab: null, dockOpen: true, rightTab: 'styles' });
        await item(name).click();
        // The window has room for one side panel (store setState), which is the layout's doing; its view is kept.
        expect(await read(), name).toMatchObject({ dockOpen: false, rightTab: 'styles' });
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

  it('is one Tab stop, with the arrows, Home and End moving through both groups', async () => {
    const stops = () => page.locator('.rail [tabindex="0"]').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
    const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.id);
    expect(await stops()).toEqual(['Pages']);
    await item('Pages').focus();
    for (const next of ['Layers', 'Insert', 'Assets', 'Content', 'SEO', 'Pages']) {
      await page.keyboard.press('ArrowDown');
      expect(await focused()).toBe(next);
      expect(await stops()).toEqual([next]);
    }
    await page.keyboard.press('ArrowUp');
    expect(await focused()).toBe('SEO');
    await page.keyboard.press('Home');
    expect(await focused()).toBe('Pages');
    await page.keyboard.press('End');
    expect(await focused()).toBe('SEO');
    await page.keyboard.press('Tab');
    expect(await focused()).toBe('after');
  });
});
