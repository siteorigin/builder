/**
 * One Enter on a command menu result runs that result and nothing else (#1371). Picking "Publish or export your
 * website…" closes the menu and opens Export, which puts focus on its first control, the Publish to web tab. The same
 * Enter must not go on to activate anything there: leave the tab, unfold Project health's notes, or open Project health.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { bundledWorkers, workerUrlBase } from './helpers/bundled-workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://command-menu-enter.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// The two dialogs as the editor draws them (src/renderer/src/Editor.tsx): whichever the store's modal names.
const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ExportModal } from ${renderer('panels/ExportModal')};`,
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  `import { NotesControl } from ${renderer('panels/NotesPopover')};`,
  `import { showProjectTasks } from ${renderer('lib/project-tasks')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // The packs the editor receives before it first renders (src/renderer/src/main.tsx).
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  'window.__store = useStore;',
  'window.__showProjectTasks = showProjectTasks;',
  "flushSync(() => useStore.setState({ screen: 'editor', rightTab: 'inspect', dockOpen: true, modal: { kind: 'cmdk' }, keptSamples: [], snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  // Every time the store names a different dialog from here on (a new modal object, not any other store update), for the
  // test to read.
  'window.__modals = [];',
  'useStore.subscribe((s, prev) => { if (s.modal !== prev.modal) window.__modals.push(s.modal?.kind ?? null); });',
  "function Modals() { const kind = useStore((s) => s.modal?.kind); return kind === 'export' ? h(ExportModal) : kind === 'cmdk' ? h(CommandMenu) : null; }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h('header', { className: 'toolbar' }, h(NotesControl)), h(Modals))));"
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
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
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
        name: 'command-menu-enter',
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
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles, workers: bundledWorkers(files) };
}

describe.skipIf(!browserInstalled)('Command menu Enter (#1371)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string; workers: Record<string, string> };
  let page: Page;
  const errors: string[] = [];
  // A blank project has notes in Project health and nothing else for Export to list.
  const project = JSON.stringify(createStarterState('blank', 'Test Studio', false)).replace(/</g, '\\u003c');
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    // Held as soon as it launches, so a bundle that fails still leaves it for afterAll to close.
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

  it('opens Export and stays there when Enter picks its result', async () => {
    await page.getByRole('combobox', { name: 'Search pages, sections, content and commands' }).fill('publish or export');
    await expect
      .poll(() => page.locator('[role="option"][aria-selected="true"]').textContent())
      .toContain('Publish or export your website');
    // The site's content searched for it too (#4298): an Enter before then waits for it.
    await page.locator('.cmdk-list[aria-busy="false"]').waitFor({ state: 'attached' });
    await page.keyboard.press('Enter');
    // Anything the same Enter went on to do has happened by the next frames.
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
    // The menu closes, Export opens, and nothing follows it.
    expect(await page.evaluate('window.__modals.filter(Boolean)')).toEqual(['export']);
    // The dialog opened on its first control, Publish to web: the same Enter did not leave it. With nowhere to publish
    // to yet, that tab leads with choosing one, and the checks wait for a target to follow (#2866).
    expect(await page.evaluate('document.activeElement?.getAttribute("role") === "tab" && document.activeElement.textContent')).toBe(
      'Publish to web'
    );
    expect(await page.getByRole('tab', { name: 'Publish to web' }).getAttribute('aria-selected')).toBe('true');
    expect(await page.getByTestId('publish-checks').count()).toBe(0);
    // Export files keeps them above its tabs, Project health's notes folded under Before you publish: the same Enter did
    // not unfold them (the dialog holds one folded state for both tabs).
    await page.getByRole('tab', { name: 'Export files' }).click();
    const review = page.getByTestId('publish-checks').locator('.publish-checks-toggle');
    await review.waitFor();
    expect(await page.getByTestId('export-health-summary').count()).toBe(1);
    expect(await review.getAttribute('aria-expanded')).toBe('false');
    expect(await page.evaluate('window.__modals.filter(Boolean)')).toEqual(['export']);
    // Enter pressed again, on purpose, works: it unfolds them, and on the link to them opens Project health.
    await review.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => review.getAttribute('aria-expanded')).toBe('true');
    await page.getByTestId('export-health-summary').getByRole('button', { name: 'Review in Project health' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate('window.__modals.filter(Boolean)')).toEqual(['export', 'health']);
    expect(errors).toEqual([]);
  });

  it('opens Notes & tasks at the new-task field or task list from Cmd/Ctrl+K without switching the right panel (#2890)', async () => {
    // Reopen Command menu with Inspector active on the right dock.
    await page.evaluate(
      `window.__store.setState({ modal: { kind: 'cmdk' }, rightTab: 'inspect', dockOpen: true, notesOpen: false, notesFocusRequest: null })`
    );
    const search = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    await search.fill('add a project task');
    await expect.poll(() => page.locator('[role="option"][aria-selected="true"]').textContent()).toContain('Add a project task…');
    await page.keyboard.press('Enter');
    await page.locator('.notes-popover [data-task-composer]').waitFor();
    await expect.poll(() => page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('New task');
    expect(await page.evaluate('window.__store.getState().rightTab')).toBe('inspect');
    expect(await page.locator('[data-tasks]').count()).toBe(1);

    // Project tasks row opens (or retargets) the popover at its Tasks tab.
    const tasksTab = '.notes-popover [role="tab"][aria-selected="true"]';
    const focusedTab = () =>
      page.evaluate(
        `document.activeElement?.matches(${JSON.stringify(tasksTab)}) ? document.activeElement.getAttribute('aria-label') : null`
      );
    await page.evaluate(`window.__store.setState({ modal: { kind: 'cmdk' }, rightTab: 'inspect' })`);
    await search.fill('project tasks');
    await expect.poll(() => page.locator('[role="option"][aria-selected="true"]').textContent()).toContain('Project tasks');
    await page.keyboard.press('Enter');
    await page.locator(tasksTab).waitFor();
    await expect.poll(focusedTab).toMatch(/^Tasks\b/);
    expect(await page.evaluate('window.__store.getState().rightTab')).toBe('inspect');

    // Read-only projects hide "Add a project task…" and keep "Project tasks", and leave a closed dock closed.
    await page.evaluate(
      `window.__store.setState((s) => ({ notesOpen: false, notesFocusRequest: null, dockOpen: false, modal: { kind: 'cmdk' }, snapshot: { ...s.snapshot, workspaceKey: 'w-ro', readOnly: { reason: 'Another window has this project open.' } } }))`
    );
    await search.fill('project task');
    await expect
      .poll(() => page.locator('[role="option"]').allTextContents())
      .toEqual(expect.arrayContaining([expect.stringContaining('Project tasks')]));
    expect((await page.locator('[role="option"]').allTextContents()).some((t) => t.includes('Add a project task'))).toBe(false);
    // Calling showProjectTasks(true) on an initially read-only opening falls back to focusing the Tasks tab without a composer.
    await page.evaluate(`window.__store.setState({ modal: null }); window.__showProjectTasks(true)`);
    await page.locator(tasksTab).waitFor();
    await expect.poll(focusedTab).toMatch(/^Tasks\b/);
    expect(await page.locator('[data-task-composer]').count()).toBe(0);
    expect(await page.evaluate('window.__store.getState().dockOpen')).toBe(false);
    expect(errors).toEqual([]);
  });

  it('lists Import… in the command menu: it opens the Import dialog with no destination, and says why it cannot (#3697)', async () => {
    const search = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    const option = page.getByRole('option', { name: /^Import…/ });
    const open = async (patch: string) => {
      await page.evaluate(
        `window.__store.setState((s) => ({ modal: { kind: 'cmdk' }, remote: { ...s.remote, phase: 'idle' }, postRead: null, snapshot: { ...s.snapshot, workspaceKey: 'w-import', readOnly: undefined }, ...${patch} }))`
      );
      await search.fill('Import…');
      await option.waitFor();
      // Other import tools can rank ahead of the unavailable command.
      for (let i = 0; i < (await page.getByRole('option').count()) && (await option.getAttribute('aria-selected')) !== 'true'; i++)
        await page.keyboard.press('ArrowDown');
      expect(await option.getAttribute('aria-selected')).toBe('true');
    };
    // Read-only, in another computer's live session, or while another import is read: listed unavailable, with the reason.
    await open(`{ snapshot: { ...window.__store.getState().snapshot, readOnly: { reason: 'Another window has this project open.' } } }`);
    expect(await option.getAttribute('aria-disabled')).toBe('true');
    expect(await option.textContent()).toContain('Read-only');
    await open(`{ remote: { ...window.__store.getState().remote, phase: 'admitted' } }`);
    expect(await option.getAttribute('aria-disabled')).toBe('true');
    expect(await option.textContent()).toContain('Not in a live session');
    await open(`{ postRead: { opening: 'w-import', requestId: 'r1', kind: 'wordpress', name: 'site.xml', progress: null } }`);
    expect(await option.getAttribute('aria-disabled')).toBe('true');
    expect(await option.textContent()).toContain('Another import is still being read');
    await page.keyboard.press('Enter');
    expect(await page.evaluate('window.__store.getState().modal?.kind')).toBe('cmdk');
    // Otherwise Enter opens Import with no collection chosen, so posts go to Posts and pages to Pages.
    await open('{}');
    expect(await option.getAttribute('aria-disabled')).toBeNull();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate('window.__store.getState().modal?.kind')).toBe('import');
    expect(await page.evaluate('window.__store.getState().modal.target')).toEqual({ collectionId: null, pages: true });
    expect(errors).toEqual([]);
  });

  it('starts a new code component from the command menu in Developer mode only (#4120)', async () => {
    const search = page.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
    const option = page.getByRole('option', { name: /^New code component…/ });
    const open = async (developerMode: boolean, readOnly: boolean) => {
      await page.evaluate(
        `window.__store.setState({ modal: null }); window.__store.setState((s) => ({ modal: { kind: 'cmdk' }, remote: { ...s.remote, phase: 'idle' }, settings: { ...s.settings, developerMode: ${developerMode}, ai: { enabled: true } }, snapshot: { ...s.snapshot, workspaceKey: 'w-code', readOnly: ${readOnly ? `{ reason: 'Another window has this project open.' }` : 'undefined'} } }))`
      );
      await search.fill('new code component');
    };
    await open(false, false);
    await expect.poll(() => search.inputValue()).toBe('new code component');
    expect(await option.count()).toBe(0);
    await open(true, true);
    await option.waitFor();
    expect(await option.getAttribute('aria-disabled')).toBe('true');
    await page.keyboard.press('Enter');
    expect(await page.evaluate('window.__store.getState().modal?.kind')).toBe('cmdk');
    await open(true, false);
    await option.waitFor();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate('window.__store.getState().modal?.kind')).toBe('new-code');
    expect(errors).toEqual([]);
  });
});
