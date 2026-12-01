/**
 * Every way to a Site details field lands on that field in Site settings, focused (#2894): Project health's and
 * Publish's links (a `site` destination), an AI result card (a `siteSettings` view), Get started's step and the command
 * menu (openSiteSettings), and the sharing previews. The workspace is built the first time one of them asks for it.
 * So does every way to the Project group's fields (#2897): the command menu's Project brief, the AI's open_in_editor
 * project_brief, an AI result card for the brief or the handover note, and the AI column's Working notes.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
// The panels reach the page through the bundle alone: imported here too, so a change to one runs this file.
import '../../src/renderer/src/panels/SiteSettings.tsx?raw';
import '../../src/renderer/src/panels/SiteDetails.tsx?raw';
import '../../src/renderer/src/lib/site-settings.ts?raw';
import '../../src/renderer/src/lib/open-destination.ts?raw';
import '../../src/renderer/src/panels/ProjectSettings.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-settings.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteSettingsView } from ${src('renderer/src/panels/SiteSettings')};`,
  `import { openSiteSharing } from ${src('renderer/src/panels/SharingPreview')};`,
  `import { openChangeView, openEditorDestination } from ${src('renderer/src/lib/open-destination')};`,
  `import { openProjectSettings, openSiteSettings } from ${src('renderer/src/lib/site-settings')};`,
  `import { openFromChat } from ${src('renderer/src/lib/actions')};`,
  `import { getState, useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  // The centre as the editor holds it: Site settings built the first time it shows, kept from then on.
  "function Centre() { const on = useStore((s) => s.workspace === 'site'); const [built, setBuilt] = useState(false); if (on && !built) setBuilt(true); return h('div', { className: 'site-settings-holder', hidden: !on, style: { position: 'relative', height: '700px', display: on ? 'flex' : 'none' } }, built ? h(SiteSettingsView, { shown: on }) : null); }",
  "window.mount = (state) => { flushSync(() => useStore.setState({ screen: 'editor', leftTab: 'pages', workspace: null, modal: { kind: 'health' }, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], missingAssets: [] } })); flushSync(() => createRoot(document.getElementById('root')).render(h(Centre))); };",
  'window.go = (dest) => openEditorDestination(dest);',
  "window.view = (v) => openChangeView(v, 'w1');",
  'window.open = (field) => openSiteSettings(field);',
  'window.sharing = (field) => openSiteSharing(field);',
  'window.project = (field) => openProjectSettings(field);',
  'window.__store = useStore;',
  // The AI's open_in_editor, asked with no dialog up (Chat says to close one first).
  "window.chat = (view) => { useStore.setState({ modal: null }); openFromChat({ kind: 'view', view }, () => true); };",
  "window.groups = () => [...document.querySelectorAll('.site-settings-view .ssv-group')].map((g) => g.dataset.group);",
  "window.content = (on) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, manifest: { ...s.snapshot.state.manifest, editingMode: on ? 'content' : 'full' } } } }));",
  "window.guest = (role) => useStore.setState((s) => ({ snapshot: { ...s.snapshot, workspaceKey: 'remote:j1' }, remote: { phase: 'admitted', joinId: 'j1', role } }));",
  "window.now = () => { const s = getState(); const a = document.activeElement; return { workspace: s.workspace, leftTab: s.leftTab, rightTab: s.rightTab, modal: s.modal, focused: a && a !== document.body ? (a.id || a.closest('[id]')?.id || a.tagName) : null, checked: a?.getAttribute('aria-checked') ?? null }; };"
].join('\n');

/** The preload bridge: edits are recorded and accepted, and every other call answers nothing. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      if (path === 'project.apply') { window.calls.push(args[0]); return Promise.resolve({ ok: true, results: [] }); }
      return Promise.resolve(undefined);
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'site-settings', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site settings did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const blank = (): ProjectState => createStarterState('blank', 'Test Studio', false);

interface Now {
  workspace: string | null;
  leftTab: string | null;
  rightTab: string;
  modal: unknown;
  focused: string | null;
  checked: string | null;
}

describe.skipIf(!browserInstalled)('Site settings’ destinations (#2894)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script>` });
    });
    await page.goto(`${SITE}/`);
    await page.evaluate(`window.mount(${JSON.stringify(blank())})`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const now = () => page.evaluate('window.now()') as Promise<Now>;
  const landed = (focused: string) => expect.poll(now).toMatchObject({ workspace: 'site', leftTab: 'site', modal: null, focused });

  // Each Site details field a destination names, and the element focus lands in (its own ID, or its card's).
  const FIELDS: Array<[string, string]> = [
    ['name', 'site-name'],
    ['description', 'site-description'],
    ['baseUrl', 'site-public-url'],
    ['favicon', 'site-favicon'],
    ['socialImage', 'site-social-image'],
    ['identity', 'site-identity-kind'],
    ['publisherUrl', 'site-identity-url'],
    ['logo', 'site-identity-logo'],
    ['sameAs', 'site-identity-profiles']
  ];

  for (const [field, focused] of FIELDS) {
    it(`takes Project health’s and Publish’s link for ${field} to its field, built on the way`, async () => {
      await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field })})`);
      await landed(focused);
    });
  }

  it('takes the Language link to the Language field', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'language' })})`);
    await expect.poll(() => page.evaluate("document.activeElement?.classList.contains('ss-lang')")).toBe(true);
    expect(await now()).toMatchObject({ workspace: 'site', modal: null });
  });

  it('opens an AI result card at the changed field, and a card naming no field at Site details’ heading', async () => {
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'details', field: 'direction' })})`);
    await expect.poll(now).toMatchObject({ workspace: 'site', checked: 'true' });
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'details', field: 'languageSelector' })})`);
    await landed('site-language-selector');
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'siteSettings', group: 'details' })})`);
    await landed('site-settings-details');
  });

  it('lands Get started’s step and the command menu’s rows on their field', async () => {
    // Get started's Change name or colors, and the command menu's Site name row, both open Site settings at the name.
    await page.evaluate("window.open('name')");
    await landed('site-name');
    await page.evaluate("window.open('baseUrl')");
    await landed('site-public-url');
  });

  it('opens the sharing previews’ links at the site’s sharing image and Public URL', async () => {
    await page.evaluate("window.sharing('socialImage')");
    await landed('site-social-image');
    await page.evaluate("window.sharing('baseUrl')");
    await landed('site-public-url');
  });

  it('names the visitor-facing description Default search description, and saves what is typed there as the site’s', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'description' })})`);
    await landed('site-description');
    await expect.poll(() => page.locator('.site-settings-view').getByText('Default search description', { exact: true }).count()).toBe(1);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Plants for small spaces.');
    await page.keyboard.press('Tab');
    await expect.poll(() => page.evaluate('window.calls.flatMap((c) => c.operations)')).toEqual([{ type: 'site.update', description: 'Plants for small spaces.' }]);
  });

  // The Project group's fields (#2897), and the element each lands on.
  const PROJECT_FIELDS: Array<[string, string]> = [
    ['description', 'project-summary'],
    ['notes', 'project-notes'],
    ['handover', 'project-handover'],
    ['contentMode', 'project-content-mode']
  ];

  for (const [field, focused] of PROJECT_FIELDS) {
    it(`takes the way to the Project group’s ${field} to its field, built on the way (#2897)`, async () => {
      await page.evaluate(`window.project(${JSON.stringify(field)})`);
      await landed(focused);
      expect(await page.evaluate('window.groups()')).toEqual(['details', 'project']);
    });
  }

  it('lands the way to the design lock on its row, which says why, while the project can’t save it (#2897)', async () => {
    await page.evaluate("window.__store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: 'Another window has this project open.', canUnlock: false } } }))");
    await page.evaluate("window.project('contentMode')");
    await landed('project-content-mode-row');
    expect(await page.locator('#project-content-mode').isDisabled()).toBe(true);
  });

  it('opens the AI’s open_in_editor project_brief, and its result cards for the brief and the handover note, at their field (#2897)', async () => {
    await page.evaluate("window.chat('project_brief')");
    await landed('project-summary');
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'brief', field: 'notes' })})`);
    await landed('project-notes');
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'brief', field: 'handover' })})`);
    await landed('project-handover');
    // A card naming no field opens at the summary.
    await page.evaluate(`window.view(${JSON.stringify({ kind: 'brief' })})`);
    await landed('project-summary');
  });

  it('marks the Project group private, names the summary Project summary, and saves what is typed there as the brief’s (#2897)', async () => {
    await page.evaluate("window.project('description')");
    await landed('project-summary');
    const group = page.locator('.ssv-group[data-group="project"]');
    expect(await group.locator('.ssv-group-description').textContent()).toMatch(/Private to this project and never part of the website/);
    expect(await group.getByLabel('Project summary').count()).toBe(1);
    expect(await group.getByLabel('AI working notes').count()).toBe(1);
    expect(await group.getByRole('switch', { name: /Lock design \(Content mode\)/ }).count()).toBe(1);
    await page.keyboard.type('A pottery studio in Hobart.');
    await page.keyboard.press('Tab');
    await expect.poll(() => page.evaluate('window.calls.flatMap((c) => c.operations)')).toEqual([{ type: 'brief.update', description: 'A pottery studio in Hobart.' }]);
  });

  it('keeps only the Project group in Content mode, open when the lock turns on, with Site details back once it is off (#2897)', async () => {
    await page.evaluate("window.open('name')");
    await landed('site-name');
    await page.evaluate('window.content(true)');
    await expect.poll(() => page.evaluate('window.groups()')).toEqual(['project']);
    expect(await now()).toMatchObject({ workspace: 'site' });
    // A Site details field is refused, and the Project group still opens.
    await page.evaluate("window.open('baseUrl')");
    await page.evaluate("window.project('notes')");
    await landed('project-notes');
    await page.evaluate('window.content(false)');
    await expect.poll(() => page.evaluate('window.groups()')).toEqual(['details', 'project']);
  });

  for (const role of ['viewer', 'collaborator']) {
    it(`never shows a ${role} the Project group or the lock (#2897)`, async () => {
      await page.evaluate(`window.guest(${JSON.stringify(role)})`);
      await page.evaluate("window.open('name')");
      await landed('site-name');
      expect(await page.evaluate('window.groups()')).toEqual(['details']);
      expect(await page.locator('#project-summary, #project-notes, #project-handover, #project-content-mode').count()).toBe(0);
      expect(await page.evaluate("window.project('notes')")).toBe(false);
    });
  }

  it('keeps the settings still in Site styles there', async () => {
    await page.evaluate(`window.go(${JSON.stringify({ kind: 'site', field: 'redirects' })})`);
    await expect.poll(now).toMatchObject({ workspace: null, rightTab: 'styles' });
  });
});
