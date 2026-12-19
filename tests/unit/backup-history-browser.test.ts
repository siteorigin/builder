/**
 * What an automatic backup recovers, said where it is set up and beside the saved versions it leaves out (#5898), and a
 * project recovered from one saying so in its saved versions and Site settings. The real panels, store and styles in a
 * real browser; the main process is a stand-in.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AutomaticBackup } from '@shared/backup';
import type { SavedVersionInfo } from '@shared/api';
// The panels are bundled from a string below, which Vitest's import graph can't see: this lets a change pick this test.
import '../../src/renderer/src/panels/SavedVersions.tsx?raw';
import '../../src/renderer/src/panels/BackupSettings.tsx?raw';
import '../../src/renderer/src/panels/ProjectSettings.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://backup-history.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('panels/Dialogs.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SavedVersionsPanel } from ${renderer('panels/SavedVersions')};`,
  `import { ProjectSettingsFields } from ${renderer('panels/ProjectSettings')};`,
  `import { useStore } from ${renderer('store')};`,
  "const snapshot = { workspaceKey: 'w1', revision: 1, state: { manifest: {}, site: {} }, conflicts: [], diagnostics: [], versions: window.__versions, backup: window.__backup };",
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot }));",
  "const settings = h('div', { className: 'site-settings-view' }, h(ProjectSettingsFields));",
  "const versions = h(SavedVersionsPanel, { active: true, foot: document.getElementById('foot'), onBusy: () => {} });",
  "flushSync(() => createRoot(document.getElementById('root')).render(window.__panel === 'settings' ? settings : versions));",
  'window.modal = () => useStore.getState().modal;'
].join('\n');

const BRIDGE = `
  const project = {};
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) =>
      key === 'then' || typeof key === 'symbol'
        ? undefined
        : path === 'project' && key in project
          ? project[key]
          : any(path ? path + '.' + key : key),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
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
        name: 'backup-history',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panels did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const automatic: AutomaticBackup = {
  folder: '/Volumes/Backup',
  intervalHours: 24,
  keep: 7,
  provider: null,
  sameDisk: false,
  lastAt: Date.UTC(2026, 11, 10, 9),
  newestAt: Date.UTC(2026, 11, 10, 9),
  newestFile: 'storefront-backup-2026-12-10T09-00-00Z-abc123.zip',
  newerMissing: false,
  count: 3,
  failure: null,
  pruneProblem: null,
  lacking: 0,
  lastWith: [],
  unheld: 0,
  running: false
};
const version = (over: Partial<SavedVersionInfo>): SavedVersionInfo => ({
  id: 'v1',
  name: 'Approved by client',
  time: '2026-12-14T09:00:00.000Z',
  auto: false,
  pinned: true,
  pages: 1,
  bytes: 1000,
  missing: [],
  ...over
});
const RECOVERED = version({ name: 'Recovered copy', auto: true, recovered: '2026-03-01T09:00:00.000Z' });

describe.skipIf(!browserInstalled)('what an automatic backup recovers (#5898)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open(panel: 'settings' | 'versions', backup: AutomaticBackup | null, list: SavedVersionInfo[] = [version({})]) {
    const context = await browser.newContext({
      viewport: { width: 760, height: 1000 },
      reducedMotion: 'reduce',
      locale: 'en-US',
      timezoneId: 'UTC'
    });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><div id="foot"></div><script>${BRIDGE}window.__panel = ${json(panel)}; window.__versions = ${json({ list, bytes: 1000 })}; window.__backup = ${json({ copies: [], automatic: backup })};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator(panel === 'settings' ? '#project-backups-row' : 'li[data-version="v1"]').waitFor();
  }

  it('says before a folder is chosen that saved versions and Git history stay with the project', async () => {
    await open('settings', null);
    const card = page.locator('#project-backups-row');
    expect(await card.innerText()).toContain('as it was when the backup was made');
    expect(await page.locator('#project-backups-history').innerText()).toMatch(
      /^Saved versions, pinned ones included, and local Git history stay with this project and aren’t in its backups\. How many backups you keep decides/
    );
  });

  it('says what the number kept leaves to recover, before the next backup removes any', async () => {
    await open('settings', { ...automatic, keep: 5 });
    const note = page.locator('#project-backup-keep-note');
    expect(await note.innerText()).toBe('No backup is removed until there are more than 5.');
    expect(await page.locator('#project-backup-keep').getAttribute('aria-describedby')).toContain('project-backup-keep-note');
    await page.context().close();
    // Fewer kept than the folder holds: what goes, counting the new one among those kept, and how to keep them all.
    await open('settings', { ...automatic, keep: 1 });
    const fewer = await page.locator('#project-backup-keep-note').innerText();
    expect(fewer).toContain('Once the next backup is safely written, all 3 backups in the folder are removed, leaving only the new one.');
    expect(fewer).toContain('Choose “The newest 5” or more to keep all 3, as the new one counts among those kept.');
    await page.context().close();
    await open('settings', { ...automatic, keep: 3 });
    expect(await page.locator('#project-backup-keep-note').innerText()).toBe(
      'Each new backup removes the oldest, so the newest 3 are kept.'
    );
  });

  it('leads with what can be recovered: the newest backup, how many the folder holds, and where it is', async () => {
    await open('settings', automatic);
    const facts = await page.locator('#project-backups-row .backup-facts').innerText();
    expect(facts).toMatch(/Newest backup\s+Dec 10, (2026, )?9:00 AM/);
    expect(facts).toMatch(/In the folder\s+3 backups/);
    expect(facts).toMatch(/Backup folder\s+Backup\s*Another drive/);
    expect(await page.locator('#project-backups-row .backup-status').innerText()).toContain('Backed up to another drive.');
  });

  it('shows no number chosen while the one recorded can’t be kept, and says none is removed (#6459)', async () => {
    await open('settings', { ...automatic, keep: null });
    const note = await page.locator('#project-backup-keep-note').innerText();
    expect(note).toContain('The number to keep recorded on this computer can’t be used.');
    expect(note).toContain('No backup is removed until you choose how many to keep.');
    const keep = page.locator('#project-backup-keep');
    expect(await keep.inputValue()).toBe('');
    expect(await keep.locator('option:checked').innerText()).toBe('Choose how many');
    expect(await keep.locator('option[value="1"]').innerText()).toBe('The newest only');
  });

  it('says beside the saved versions that automatic backups leave them out, while there are any', async () => {
    await open('versions', automatic);
    expect(await page.getByTestId('versions-not-backed-up').innerText()).toContain('Saved versions aren’t in automatic backups.');
    await page.context().close();
    await open('versions', null);
    expect(await page.getByTestId('versions-not-backed-up').count()).toBe(0);
  });

  it('tells a recovered project’s first version by when its backup was made, and leads back to it from Site settings', async () => {
    await open('versions', null, [RECOVERED]);
    const row = await page.locator('li[data-version="v1"]').innerText();
    expect(row).toContain('Recovered copy');
    expect(row).toMatch(/Opened from the backup made Mar 1(,| )/);
    await page.context().close();
    await open('settings', null, [version({ id: 'v2' }), RECOVERED]);
    expect(await page.getByRole('button', { name: 'Restore original handover…' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Restore recovered copy…' }).click();
    expect(await page.evaluate('window.modal()')).toMatchObject({ kind: 'history', tab: 'versions', versionId: 'v1' });
  });
});
