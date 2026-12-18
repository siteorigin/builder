/**
 * The Command Menu and Project health for a guest in another computer's live session (#1853), in a real browser: both
 * open over the host's project, as the editor lets a dialog open there (REMOTE_MODALS), and each offers only what the
 * guest's role reaches. The same project opened on this computer offers everything.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { bundledWorkers, workerUrlBase } from './helpers/bundled-workers';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Diagnostic } from '@shared/api';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { validateState } from '@pipeline/validate';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://remote-guest-menus.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { isRemoteShell, REMOTE_MODALS } from ${renderer('lib/remote-session')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const role = window.__role;',
  // Admitted as `role` to the host's project, shown under its remote opening; or the project on this computer.
  "const remote = role ? { phase: 'admitted', joinId: 'join-1', role, projectName: 'Acme', participants: [] } : { phase: 'idle', ended: null };",
  "const readOnly = role === 'viewer' ? { reason: 'You are viewing this live session.' } : role === 'copy-editor' ? { reason: 'You edit words and pictures.', copyOnly: { paused: false } } : null;",
  "const snapshot = { state: window.__project, revision: 1, workspaceKey: role ? 'remote:join-1' : 'w1', conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: window.__diagnostics, readOnly };",
  "flushSync(() => useStore.setState({ screen: 'editor', remote, snapshot, pageId: window.__project.site.homePageId, modal: null, dockOpen: false, keptSamples: [], keptSampleContent: [] }));",
  // The editor's own rule (Editor): over the host's project, a dialog it does not let a guest open is never mounted.
  "function Modals() { const kind = useStore((s) => { const k = s.modal?.kind; return k && isRemoteShell(s) && !REMOTE_MODALS.has(k) ? null : k; }); return kind === 'cmdk' ? h(CommandMenu) : kind === 'health' ? h(HealthModal) : null; }",
  'window.store = useStore;',
  'window.__open = (kind) => flushSync(() => useStore.setState({ modal: { kind } }));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Modals)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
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
        name: 'remote-guest-menus',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the dialogs did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n'),
    workers: bundledWorkers(files)
  };
}

type Role = 'collaborator' | 'viewer' | 'copy-editor' | null;

describe.skipIf(!browserInstalled)('the Command Menu and Project health for a live session’s guest (#1853)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string; workers: Record<string, string> };
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Acme', false);
  const home = state.site.homePageId;
  // The starter's own findings (its sample content among them), an image whose file is missing, and a heading warning.
  const diagnostics: Diagnostic[] = [
    ...validateState(state),
    { severity: 'warning', code: 'ASSET_FILE_MISSING', message: 'Harbour photo has no file.', owner: { kind: 'asset', id: 'a_harbour' } },
    { severity: 'warning', code: 'HEADING_MISSING_H1', message: 'The Home page has no Heading 1.', owner: { kind: 'page', id: home } }
  ];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const load = async (role: Role) => {
    if (page && !page.isClosed()) await page.context().close();
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (Object.hasOwn(built.workers, path))
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.workers[path] });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__diagnostics = ${json(diagnostics)}; window.__packs = ${json(listThemes())}; window.__role = ${json(role)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  };

  /** Every row the Command Menu lists for a search, by its label. */
  const menuRows = async (query: string): Promise<string[]> => {
    await page.evaluate("window.__open('cmdk')");
    const box = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    await box.fill(query);
    // A search the role has nothing for lists no rows at all: wait for the menu to have answered it, the site's content
    // searched too (#4298).
    await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    return page.locator('[role="option"] .cmdk-label').allTextContents();
  };
  const COMMANDS = [
    'Leave live session…',
    'Close project',
    'New project…',
    'Open project…',
    'Preview at phone width',
    'Zoom to 100%',
    'AI chat',
    'Site styles',
    'Redirects',
    'Add page…',
    'Publish or export your website…',
    'Version history…',
    'Change history…',
    'Save version…',
    'Project brief',
    'Undo',
    'Redo',
    'Create component…',
    'Project health…',
    'App settings…',
    'Find and replace…',
    'Show the page outline'
  ];
  const PANELS = [
    'Show the Pages panel',
    'Show the Content panel',
    'Show the Layers panel',
    'Show the Insert panel',
    'Show the Components panel',
    'Show the Assets panel',
    'Show the SEO panel'
  ];
  /** Which of `labels` the menu lists, each searched for on its own. */
  const listed = async (labels: string[]) => {
    const out: string[] = [];
    for (const label of labels)
      if ((await menuRows(label.replace(/…$/, ''))).some((row) => row.replace(/\s+/g, ' ').trim() === label)) out.push(label);
    return out;
  };

  it.each([
    [
      'collaborator',
      [
        'Leave live session…',
        'Preview at phone width',
        'Zoom to 100%',
        'AI chat',
        'Site styles',
        'Redirects',
        'Add page…',
        'Undo',
        'Redo',
        'Project health…',
        'App settings…',
        'Find and replace…',
        'Show the page outline'
      ],
      [
        'Show the Pages panel',
        'Show the Content panel',
        'Show the Layers panel',
        'Show the Insert panel',
        'Show the Components panel',
        'Show the SEO panel'
      ]
    ],
    [
      'viewer',
      [
        'Leave live session…',
        'Preview at phone width',
        'Zoom to 100%',
        'Site styles',
        'Redirects',
        'Project health…',
        'App settings…',
        'Find and replace…',
        'Show the page outline'
      ],
      ['Show the Pages panel', 'Show the Layers panel', 'Show the Insert panel', 'Show the Components panel']
    ],
    [
      'copy-editor',
      [
        'Leave live session…',
        'Preview at phone width',
        'Zoom to 100%',
        'Undo',
        'Redo',
        'Project health…',
        'App settings…',
        'Find and replace…',
        'Show the page outline'
      ],
      ['Show the Pages panel', 'Show the Content panel', 'Show the Layers panel', 'Show the SEO panel']
    ]
  ] as const)('opens for a %s with only the commands and panels its role reaches', async (role, commands, panels) => {
    await load(role);
    expect(await listed(COMMANDS)).toEqual(commands);
    expect(await listed(PANELS)).toEqual(panels);
    // A copy editor inserts nothing; the others are offered what Insert offers, a collaborator to place it.
    const inserts = (await menuRows('Heading')).filter(
      (row) => row.includes('Heading') && !row.startsWith('Go to') && !/^(Edit with AI|Ask AI):/.test(row.trim())
    );
    expect(inserts.length > 0).toBe(role === 'collaborator');
  });

  it('opens on this computer with every command and panel', async () => {
    await load(null);
    expect(await listed(COMMANDS)).toEqual(COMMANDS.filter((c) => c !== 'Leave live session…'));
    expect(await listed(PANELS)).toEqual(PANELS);
  });

  it('offers no new page over a read-only project on this computer (#2723)', async () => {
    await load(null);
    await page.evaluate(
      "window.store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: 'Read-only.', canUnlock: false } } }))"
    );
    await menuRows('Add page');
    const row = page.locator('[role="option"]', { hasText: 'Add page…' });
    expect(await row.getAttribute('aria-disabled')).toBe('true');
    expect(await row.textContent()).toContain('Read-only');
    // Choosing it anyway asks for no page.
    await page.evaluate("window.__asked = 0; window.addEventListener('builder-add-page', () => window.__asked++)");
    await row.click({ force: true });
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    expect(await page.evaluate('window.__asked')).toBe(0);
  });

  /** The labels of Project health's buttons in the rows of a list. */
  const health = async () => {
    await page.evaluate("window.__open('health')");
    await page.getByRole('dialog', { name: 'Project health' }).waitFor();
    const samples = page.locator('[data-group="samples"]');
    await samples.locator('.sample-area-toggle', { hasText: 'Site settings' }).click();
    // A row's own actions; its check's options (#4553) are counted on their own.
    const siteActions = samples
      .locator('.health-row', { hasText: 'Site description' })
      .getByRole('button')
      .and(page.locator(':not(.health-rule-menu)'));
    return {
      warnings: await page.locator('[data-group="warnings"] .health-row').count(),
      buttons: new Set((await page.locator('.health-body button').allTextContents()).map((t) => t.trim())),
      // By name, since a sample's is drawn as its icon alone.
      aiFixes: await page
        .locator('.health-body')
        .getByRole('button', { name: /^Fix with AI\b/ })
        .count(),
      keeps: await samples.locator('.sample-keep').count(),
      siteRow: await siteActions.allTextContents(),
      siteNames: await siteActions.evaluateAll((els) =>
        els.map((el) => (el as unknown as { getAttribute(name: string): string | null }).getAttribute('aria-label'))
      ),
      ruleMenus: await page.locator('.health-body .health-rule-menu').count()
    };
  };

  it.each(['collaborator', 'viewer', 'copy-editor'] as const)(
    'opens Project health for a %s with the host’s findings and none of the host’s actions',
    async (role) => {
      await load(role);
      const seen = await health();
      // The findings are listed as on this computer.
      await load(null);
      expect(seen.warnings).toBe((await health()).warnings);
      expect(seen.warnings).toBeGreaterThanOrEqual(2);
      // The heading warning leads to the page's outline in Layers, which every guest has.
      expect(seen.buttons.has('Show headings')).toBe(true);
      // Assets, the website tools and keeping a sample on purpose are the host's.
      for (const host of ['Open in Assets', 'Reinstall', 'Keep it', 'Keep', 'Fix with AI'])
        expect(seen.buttons.has(host), host).toBe(false);
      expect([...seen.buttons].filter((b) => b.startsWith('Keep all'))).toEqual([]);
      expect(seen.keeps).toBe(0);
      expect(seen.aiFixes).toBe(0);
      // Turning a check off or changing its severity is the host's: the project's rules are the team's (#4553).
      expect(seen.ruleMenus).toBe(0);
      // A site setting opens in Site styles, which a copy editor does not have.
      expect(seen.siteRow).toEqual(role === 'copy-editor' ? [] : ['Go to Default search description']);
      // Site details, where an empty publisher detail is entered (#4114), is offered where the role reaches it.
      expect(seen.buttons.has('Go to Site details')).toBe(role !== 'copy-editor');
      // A sample contact detail is replaced by a collaborator; a guest that cannot edit finds it on the pages.
      const replaces = role === 'collaborator';
      expect(seen.buttons.has('Find on pages…')).toBe(!replaces);
      expect(seen.buttons.has('Replace everywhere…') || seen.buttons.has('Replace on pages…')).toBe(replaces);
    }
  );

  it('opens Project health on this computer with its own actions', async () => {
    await load(null);
    const seen = await health();
    for (const own of ['Open in Assets', 'Reinstall', 'Keep it', 'Show headings']) expect(seen.buttons.has(own), own).toBe(true);
    expect(seen.keeps).toBeGreaterThan(0);
    expect(seen.aiFixes).toBeGreaterThan(0);
    expect(seen.ruleMenus).toBeGreaterThan(0);
    // Fix with AI is drawn as its icon and Keep in one word, each named in full with its item (#5886).
    expect(seen.siteRow).toEqual(['Go to Default search description', ' ', 'Keep']);
    expect(seen.siteNames.slice(1)).toEqual([
      expect.stringMatching(/^Fix with AI, Site description\b/),
      expect.stringMatching(/^Keep as is, Site description\b/)
    ]);
    expect(seen.buttons.has('Replace everywhere…') || seen.buttons.has('Replace on pages…')).toBe(true);
    expect(seen.buttons.has('Find on pages…')).toBe(false);
  });

  it('finds words on the pages for a collaborator, and leaves a copy editor to Find and replace for them', async () => {
    const heading = 'Calm, considered spaces';
    await load('collaborator');
    expect((await menuRows(heading)).some((row) => row.includes(heading) && !row.includes('“'))).toBe(true);
    await load('copy-editor');
    const rows = await menuRows(heading);
    expect(rows.some((row) => row.includes(heading) && !row.includes('“'))).toBe(false);
    expect(rows.some((row) => row.startsWith('Search all site content for') || row.startsWith('Open'))).toBe(true);
    expect(await page.locator('.cmdk-empty').count()).toBe(0);
    // Also when a page or command answers the search too: Find and replace is still offered for the words.
    const both = await menuRows('phone');
    expect(both).toContain('Preview at phone width');
    expect(both.some((row) => row.startsWith('Search all site content for') || row.startsWith('Open'))).toBe(true);
  });
});
