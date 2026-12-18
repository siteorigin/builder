/**
 * The command menu finds what the editor calls things (#1809): History's Saved versions by "Saved versions", "Restore
 * version" or "Snapshots", and Share, Redirects and Client review pages by their own names. Each search is typed into the
 * real menu, and Enter on its first result opens the place it names.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { bundledWorkers, workerUrlBase } from './helpers/bundled-workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://command-menu-search.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ExportModal } from ${renderer('panels/ExportModal')};`,
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  `import { SiteSettingsView } from ${renderer('panels/SiteSettings')};`,
  `import { ShareControl } from ${renderer('panels/SharePopover')};`,
  `import { HelpReader } from ${renderer('components/StudioHelp')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'cmdk' }, dockOpen: false, keptSamples: [], snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  // The test reads the store, and opens the menu again for the next search.
  'window.__store = () => { const s = useStore.getState(); return { modal: s.modal, viewport: s.viewport, zoom: s.zoom, mode: s.mode, shareOpen: s.shareOpen, rightTab: s.rightTab, dockOpen: s.dockOpen, workspace: s.workspace, group: s.siteSettingsGroup, section: document.activeElement?.closest?.("[data-section]")?.dataset.section ?? null, focused: document.activeElement?.id || document.activeElement?.closest?.("[id]")?.id || null }; };',
  "window.__reopen = () => flushSync(() => useStore.setState({ modal: { kind: 'cmdk' }, zoom: 'fit', fitScale: 63, viewport: 1280, styleScope: 'base', mode: 'edit', shareOpen: false, rightTab: 'inspect', dockOpen: false, leftTab: 'pages', siteSettingsGroup: 'details' }));",
  // What the project's history can step, as the main process says it (#4154).
  'window.__history = (history) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, history } })));',
  // Site settings, built once the menu opens it, so where a row lands can be read.
  "function Centre() { const on = useStore((s) => s.workspace === 'site'); return on ? h('div', { style: { height: '600px', display: 'flex' } }, h(SiteSettingsView, { shown: true })) : null; }",
  "function Modals() { const kind = useStore((s) => s.modal?.kind); return kind === 'export' ? h(ExportModal) : kind === 'cmdk' ? h(CommandMenu) : kind === 'help' ? h(HelpReader) : null; }",
  // The toolbar's Share button, at its compact size, with the popover it opens.
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(ShareControl, { compact: true }), h(Modals), h(Centre))));"
].join('\n');

/**
 * The preload bridge: every call answers nothing, but those the Publish dialog's Git destination makes as it opens,
 * which answer no repository.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const project = new Proxy({}, { get: (_, key) =>
    key === 'gitRemoteStatus' ? async () => ({ ok: true, remote: null })
    : key === 'gitPublicationAuthor' ? async () => ({ ok: true, saved: null, suggested: {} })
    : any('project.' + String(key)) });
  const help = { list: async () => ({ status: 'ok', sections: [{ ref: 'help:a.one', article: 'a.one', anchor: null, articleTitle: 'First topic', heading: 'First topic', locale: 'en' }] }) };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'help' ? help : key === 'then' ? undefined : any(String(key))) });
`;

async function bundle(): Promise<{ script: string; styles: string; workers: Record<string, string> }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"', ...workerUrlBase(SITE) },
    plugins: [
      {
        name: 'command-menu-search',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the menu did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles, workers: bundledWorkers(files) };
}

/** Pages with accented titles and words, and a nested address with a page below it (#2296). */
function withAccentedPages(state: ProjectState): ProjectState {
  const home = state.pages[state.site.homePageId];
  const add = (id: string, title: string, route: string, words?: string) => {
    const nodes: ProjectState['pages'][string]['nodes'] = words
      ? { [`n_${id}`]: { id: `n_${id}`, kind: 'text', tag: 'p', rich: true, text: [{ type: 'p', spans: [{ text: words }] }] } }
      : {};
    state.pages[id] = { ...structuredClone(home), id, title, route, nodes, rootIds: Object.keys(nodes) };
    state.site.pageOrder.push(id);
  };
  add('pg_zurich', 'Zürich office', '/zurich-office/', 'Lunch at the Café Terrace in Zürich.');
  add('pg_transport', 'Transport', '/departments/transport/');
  add('pg_routes', 'Routes', '/departments/transport/routes/');
  add('pg_ka', 'Plain', '/か/');
  add('pg_ga', 'Voiced', '/が/');
  add('pg_plaid', 'Plaid', '/plaid/');
  return state;
}

type Seen = {
  modal: { kind: string; tab?: string; section?: string } | null;
  viewport: number;
  zoom: number | 'fit';
  mode: string;
  shareOpen: boolean;
  rightTab: string;
  dockOpen: boolean;
  workspace: string | null;
  group: string;
  section: string | null;
  focused: string | null;
};

describe.skipIf(!browserInstalled)('Command menu search (#1809)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string; workers: Record<string, string> };
  let page: Page;
  const errors: string[] = [];
  const project = JSON.stringify(withAccentedPages(createStarterState('blank', 'Test Studio', false))).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (Object.hasOwn(built.workers, path))
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.workers[path] });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** Types the search into a freshly opened menu, presses Enter on its first result, and returns what the store then holds. */
  async function pick(query: string): Promise<Seen> {
    await page.evaluate('window.__reopen()');
    const box = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    await box.fill(query);
    await expect.poll(() => page.locator('[role="option"]').count()).toBeGreaterThan(0);
    // The site's content searched for it too (#4298), so the first row is the one the whole search lists first.
    await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
    await page.keyboard.press('Enter');
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
    return (await page.evaluate('window.__store()')) as Seen;
  }

  it.each(['Saved versions', 'Restore', 'Restore version', 'Snapshots'])('"%s" opens History at Saved versions', async (query) => {
    expect((await pick(query)).modal).toEqual({ kind: 'history', tab: 'versions' });
    expect(errors).toEqual([]);
  });

  it.each([
    ['Version history', { kind: 'history', tab: 'versions' }],
    ['Save version', { kind: 'history', tab: 'versions' }],
    ['App settings', { kind: 'settings' }]
  ])('"%s" runs the row the toolbar’s menus name the same way (#2888)', async (query, modal) => {
    expect((await pick(query)).modal).toEqual(modal);
    expect(errors).toEqual([]);
  });

  // The undo list has a command of its own, named for what it lists (#4217).
  it.each(['Change history', 'undo steps'])('"%s" opens History at Changes', async (query) => {
    expect((await pick(query)).modal).toEqual({ kind: 'history' });
    expect(errors).toEqual([]);
  });

  it.each([
    ['Zoom in', 0.75],
    ['Zoom out', 0.5],
    ['Zoom to 100%', 1]
  ] as const)('"%s" zooms the canvas from Fit at 63%% to %s, as its key does (#4198)', async (query, zoom) => {
    expect((await pick(query)).zoom).toBe(zoom);
    expect(errors).toEqual([]);
  });

  it.each([
    ['next narrower size', 834],
    ['next wider size', 1920]
  ] as const)('"%s" steps the preview from Desktop to %s, as its key does (#6985)', async (query, viewport) => {
    expect((await pick(query)).viewport).toBe(viewport);
    expect(errors).toEqual([]);
  });

  it('names the keys of the canvas’s zoom and of the switch to Preview on their rows (#4198)', async () => {
    const keys = async (query: string, label: string) => {
      await page.evaluate('window.__reopen()');
      await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill(query);
      const row = page.locator('[role="option"]', { has: page.locator('.cmdk-label', { hasText: new RegExp(`^\\s*${label}\\s*$`) }) });
      const kbd = ((await row.first().locator('kbd').textContent()) ?? '').replace(/\s+/g, '');
      // Closed again, so the next search starts from an empty box.
      await page.keyboard.press('Escape');
      await expect.poll(async () => ((await page.evaluate('window.__store()')) as Seen).modal).toBeNull();
      return kbd;
    };
    expect(await keys('Zoom in', 'Zoom in')).toMatch(/9$/);
    expect(await keys('Zoom out', 'Zoom out')).toMatch(/8$/);
    expect(await keys('Zoom to fit', 'Zoom to fit the window')).toMatch(/1$/);
    expect(await keys('Zoom to 100', 'Zoom to 100%')).toMatch(/0$/);
    expect(await keys('Switch to preview', 'Switch to preview')).toMatch(/P$/);
    expect(await keys('next narrower', 'Preview at the next narrower size')).toMatch(/H$/);
    expect(await keys('next wider', 'Preview at the next wider size')).toMatch(/O$/);
    expect(errors).toEqual([]);
  });

  it('files App settings, AI assistant settings, Keyboard shortcuts and the project rows under App (#2888)', async () => {
    await page.evaluate('window.__reopen()');
    const app = page.getByRole('group', { name: 'App', exact: true });
    await app.waitFor();
    const rows = (await app.locator('[role="option"] .cmdk-label').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
    expect(rows).toEqual(
      expect.arrayContaining(['New project…', 'Open project…', 'Keyboard shortcuts', 'App settings…', 'AI assistant settings…'])
    );
    const commands = (
      await page.getByRole('group', { name: 'Commands', exact: true }).locator('[role="option"] .cmdk-label').allTextContents()
    ).map((t) => t.replace(/\s+/g, ' ').trim());
    expect(commands).toEqual(expect.arrayContaining(['Version history…', 'Change history…', 'Save version…']));
    for (const gone of ['Settings…', 'History…', 'Saved versions…']) expect(commands).not.toContain(gone);
    expect(errors).toEqual([]);
  });

  it('shows each command’s keys as Settings’ Keyboard shortcuts lists them, App settings included (#4154)', async () => {
    /** The keys beside the row the search finds by its label, or null when it shows none. */
    const keysOf = async (query: string, label: string) => {
      await page.evaluate('window.__reopen()');
      await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill(query);
      const row = page
        .locator('[role="option"]')
        .filter({ has: page.locator('.cmdk-label', { hasText: label }) })
        .first();
      await row.waitFor();
      const kbd = row.locator('kbd');
      return (await kbd.count()) ? kbd.textContent() : null;
    };
    // The bridge names no platform, so the keys are written as Linux writes them.
    expect(await keysOf('App settings', 'App settings…')).toBe('Ctrl+,');
    expect(await keysOf('Keyboard shortcuts', 'Keyboard shortcuts')).toBe('Ctrl+/');
    expect(await keysOf('Find and replace', 'Find and replace…')).toBe('Ctrl+Shift+F');
    expect(await keysOf('Add a project task', 'Add a project task…')).toBe('Ctrl+Shift+T');
    expect(await keysOf('right panel', 'Show the right panel')).toBe('Ctrl+Shift+\\');
    expect(await keysOf('Publish or export', 'Publish or export your website…')).toBe('Ctrl+E');
    // Redo, once there is something to redo, shows the reference's key for the platform, not Undo's with Shift by habit.
    await page.evaluate('window.__history({ canUndo: true, canRedo: true, entries: [] })');
    try {
      expect(await keysOf('Redo', 'Redo')).toBe('Ctrl+Shift+Z');
      expect(await keysOf('Undo', 'Undo')).toBe('Ctrl+Z');
    } finally {
      await page.evaluate('window.__history(undefined)');
    }
    // A command the reference has no row for shows no keys.
    expect(await keysOf('Project tasks', 'Project tasks')).toBeNull();
    expect(errors).toEqual([]);
  });

  it.each(['Share', 'Live session'])('"%s" opens the Share popover, with focus in it', async (query) => {
    const seen = await pick(query);
    expect(seen.modal).toBeNull();
    expect(seen.shareOpen).toBe(true);
    await expect.poll(() => page.getByRole('heading', { name: 'Share', exact: true }).isVisible()).toBe(true);
    // Still open frames later, and holding focus: closing the menu did not close it again.
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 100))))');
    expect(((await page.evaluate('window.__store()')) as Seen).shareOpen).toBe(true);
    expect(await page.evaluate('!!document.querySelector(".share-popover")?.contains(document.activeElement)')).toBe(true);
    expect(errors).toEqual([]);
  });

  it('"Redirects" opens Site settings at its Redirects group, from a closed dock', async () => {
    const seen = await pick('Redirects');
    expect(seen.modal).toBeNull();
    expect(seen.workspace).toBe('site');
    expect(seen.group).toBe('redirects');
    // A redirect being written takes focus, else Add redirect.
    await expect
      .poll(async () => (await page.evaluate('window.__store()')) as Seen)
      .toMatchObject({ section: 'site-redirects', focused: 'site-redirects-add' });
    expect(errors).toEqual([]);
  });

  // Site details' fields are in Site settings (#2894), each reached by its own name or the words people use for it.
  it.each(['Site settings', 'Multilingual', 'Site name', 'Favicon', 'Public URL', 'Default search description'])(
    '"%s" opens Site settings',
    async (query) => {
      const seen = await pick(query);
      expect(seen.modal).toBeNull();
      expect(seen.workspace).toBe('site');
      expect(errors).toEqual([]);
    }
  );

  // The brief, the welcome note and the design lock are in Site settings' Project group (#2897): each row opens it,
  // and its field is focused there (site-settings-destinations-browser), in Content mode too.
  it.each(['Project brief', 'AI working notes', 'Edit welcome note', 'Lock design'])(
    '"%s" opens Site settings for its field in the Project group',
    async (query) => {
      const seen = await pick(query);
      expect(seen.modal).toBeNull();
      expect(seen.workspace).toBe('site');
      expect(errors).toEqual([]);
    }
  );

  // Each of the twelve sections is in Site settings (#2896), in the group that holds it.
  it.each([
    ['Plausible', 'code', 'site-integrations'],
    ['heatmaps', 'code', 'site-integrations'],
    ['Fathom Analytics', 'code', 'site-integrations'],
    ['Umami', 'code', 'site-integrations'],
    ['Cloudflare Web Analytics', 'code', 'site-integrations'],
    ['Google Analytics', 'code', 'site-integrations'],
    ['self-hosted', 'code', 'site-integrations'],
    ['Microsoft Clarity', 'code', 'site-integrations'],
    ['Piwik', 'code', 'site-integrations'],
    ['GoatCounter', 'code', 'site-integrations'],
    ['AdWords', 'code', 'site-integrations'],
    ['Google Search Console', 'visibility', 'site-verification'],
    ['msvalidate', 'visibility', 'site-verification'],
    ['Head HTML', 'code', 'site-code'],
    ['SearchSocket', 'search', 'site-search'],
    ['Upstash', 'search', 'site-search'],
    ['llms.txt', 'visibility', 'site-agents'],
    ['robots.txt', 'visibility', 'site-crawlers'],
    ['Translations', 'text', 'site-visitor-text'],
    ['404', 'text', 'site-not-found']
  ])('"%s" opens Site settings at its section, expanded and focused', async (query, group, section) => {
    const seen = await pick(query);
    expect(seen.workspace).toBe('site');
    expect(seen.group).toBe(group);
    // Its own section, with focus in it (on its control, or its heading where it has no control to name).
    await expect.poll(async () => ((await page.evaluate('window.__store()')) as Seen).section).toBe(section);
    const box = page.locator(`[data-section="${section}"]`);
    // A group's one section (Site search) has no fold of its own: it is shown whole, as one card.
    if (section === 'site-search') expect(await box.locator('.section-head').count()).toBe(0);
    else expect(await box.locator('.section-head').getAttribute('aria-expanded')).toBe('true');
    await expect.poll(() => page.evaluate(`!!document.activeElement?.closest('[data-section="${section}"]')`)).toBe(true);
    expect(errors).toEqual([]);
  });

  it.each(['Dark mode', 'External editor'])('"%s" opens Settings', async (query) => {
    expect((await pick(query)).modal).toEqual({ kind: 'settings' });
  });

  it.each(['Keybindings', 'Keyboard shortcuts', 'Cheat sheet'])(
    '"%s" opens Settings on the keyboard shortcuts reference (#2267)',
    async (query) => {
      expect((await pick(query)).modal).toEqual({ kind: 'settings', tab: 'shortcuts', focus: 'keyboard-shortcuts' });
    }
  );

  // The manual is found by its name and by "help", apart from the AI chat's guide and the shortcuts (#6860).
  it.each(['Studio Help', 'studio help', 'manual', 'documentation'])('"%s" opens Studio Help', async (query) => {
    expect((await pick(query)).modal).toMatchObject({ kind: 'help' });
    expect(errors).toEqual([]);
  });

  it('Studio Help opens ready to search, and closes back to what the menu was opened from', async () => {
    // Any menu or dialog an earlier test left open is closed, so the button can take focus before the menu opens.
    await page.evaluate('window.__reopen()');
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    const share = page.getByRole('button', { name: /Share/ });
    await share.focus();
    await pick('Studio Help');
    const field = page.getByRole('dialog', { name: 'Studio Help' }).getByRole('searchbox');
    await expect.poll(() => field.and(page.locator(':focus')).count()).toBe(1);
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Studio Help' }).waitFor({ state: 'detached' });
    await expect.poll(() => share.and(page.locator(':focus')).count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it('"help" lists Studio Help first, with the AI chat guide and Keyboard shortcuts beside it', async () => {
    await page.evaluate('window.__reopen()');
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('help');
    await expect.poll(() => page.getByRole('option').first().textContent()).toContain('Studio Help');
    for (const name of [/AI chat guide/, /Keyboard shortcuts/]) expect(await page.getByRole('option', { name }).count()).toBe(1);
  });

  it('"OpenAI" opens Settings at the AI tab', async () => {
    expect((await pick('OpenAI')).modal).toEqual({ kind: 'settings', tab: 'ai' });
  });

  it('"Broken links" opens Project health', async () => {
    expect((await pick('Broken links')).modal).toEqual({ kind: 'health' });
  });

  // The primary action reads Publish (#2497): either word finds it, as does the shortcut's old name.
  it.each(['Publish', 'Export', 'Deploy'])('"%s" opens the Publish dialog', async (query) => {
    expect((await pick(query)).modal).toEqual({ kind: 'export' });
    await expect.poll(() => page.getByRole('dialog', { name: 'Publish your website' }).count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it('"Client review" opens the Client review dialog for the open project (#5931)', async () => {
    expect((await pick('Client review')).modal).toMatchObject({ kind: 'client-review', opening: 'w1' });
    expect(errors).toEqual([]);
  });

  it('Export opened as usual offers Client review as a row of its own', async () => {
    await page.evaluate('window.__reopen()');
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('publish or export');
    await expect
      .poll(() => page.locator('[role="option"][aria-selected="true"]').textContent())
      .toContain('Publish or export your website');
    await page.keyboard.press('Enter');
    await page.getByRole('tab', { name: 'Export files' }).click();
    await expect.poll(() => page.locator('.export-client-review').getByRole('button', { name: 'Open Client review' }).count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it('opens Desktop for the desktop width, and Wide desktop by its own name (#4730)', async () => {
    const box = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    const chosen = page.locator('[role="option"][aria-selected="true"]');
    for (const [query, label] of [
      ['desktop width', 'Preview at desktop width'],
      ['wide desktop', 'Preview at wide desktop width'],
      ['1920', 'Preview at wide desktop width']
    ]) {
      await page.evaluate('window.__reopen()');
      await box.fill(query);
      await expect.poll(() => chosen.textContent(), { message: query }).toContain(label);
    }
    expect(errors).toEqual([]);
  });

  it('finds pages and words without the accents they are written with, and marks them as written (#2296)', async () => {
    await page.evaluate('window.__reopen()');
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('zurich');
    const options = page.locator('[role="option"]');
    await expect
      .poll(() => options.allTextContents())
      .toEqual(
        expect.arrayContaining([expect.stringContaining('Zürich office'), expect.stringContaining('Lunch at the Café Terrace in Zürich')])
      );
    await expect.poll(() => page.locator('[role="option"] mark').allTextContents()).toContain('Zürich');
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('cafe terrace');
    await expect.poll(() => options.allTextContents()).toEqual(expect.arrayContaining([expect.stringContaining('Café Terrace')]));
    expect(errors).toEqual([]);
  });

  it('finds commands despite a typo, exact matches first, and never for a short word (#4197)', async () => {
    const box = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    const options = page.locator('[role="option"]');
    await page.evaluate('window.__reopen()');
    for (const [typo, name] of [
      ['stlyes', 'Site styles'],
      ['pubish', 'Publish'],
      ['seting', 'ettings']
    ]) {
      await box.fill(typo);
      await expect.poll(async () => (await options.allTextContents()).some((t) => t.includes(name))).toBe(true);
      expect(await page.getByText(`No matches for “${typo}”`).count()).toBe(0);
    }
    // A word of three letters or fewer matches exactly or not at all.
    await box.fill('sxy');
    await expect.poll(() => page.getByText('No matches for “sxy”').count()).toBeGreaterThan(0);
    // The exact match leads its near misses: the page Plain before the page Plaid.
    await box.fill('plain');
    await expect
      .poll(async () => {
        const rows = await options.allTextContents();
        const at = (title: string) => rows.findIndex((t) => t.includes(title));
        return at('Plain') >= 0 && at('Plaid') > at('Plain');
      })
      .toBe(true);
    expect(errors).toEqual([]);
  });

  it('opens up the things to insert found by a keyword for that search alone, never the menu with nothing typed', async () => {
    const box = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    const options = page.locator('[role="option"]');
    const more = page.getByRole('option', { name: /^Show \d+ more to insert$/ });
    const settled = () => page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
    await page.evaluate('window.__reopen()');
    // The menu may still be open on the last test's search (reopening an open menu keeps it): start with nothing typed.
    await box.fill('');
    await expect.poll(() => box.inputValue()).toBe('');
    await expect.poll(() => options.count()).toBeGreaterThan(0);
    await settled();
    const unfiltered = await options.allTextContents();
    // A short search that finds things to insert by a keyword as well as by name.
    let query = '';
    for (const q of ['pa', 'co', 'im', 'li', 'bu', 'te']) {
      await box.fill(q);
      await settled();
      if (await more.count()) {
        query = q;
        break;
      }
    }
    expect(query).not.toBe('');
    await more.click();
    await expect.poll(() => more.count()).toBe(0);
    // Cleared, the menu is as it was before the search: its own list of things to insert stays folded.
    await box.fill('');
    await settled();
    await expect.poll(() => options.allTextContents()).toEqual(unfiltered);
    // And the same search again is compact again.
    await box.fill(query);
    await settled();
    await expect.poll(() => more.count()).toBe(1);
    expect(errors).toEqual([]);
  });

  it('takes a nested address typed without its closing slash as just that page (#2296)', async () => {
    await page.evaluate('window.__reopen()');
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('/departments/transport');
    const options = page.locator('[role="option"]');
    await expect.poll(() => options.allTextContents()).toEqual([expect.stringContaining('Transport')]);
    expect(await options.first().textContent()).not.toContain('Routes');
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('/departments/transport/');
    await expect.poll(() => options.allTextContents()).toEqual([expect.stringContaining('Transport')]);
    // A literal address goes before one that only folds to it.
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('/が/');
    await expect.poll(() => options.allTextContents()).toEqual([expect.stringContaining('Voiced')]);
    expect(errors).toEqual([]);
  });
});
