/**
 * The Assets panel's source switcher and hosted media browser (#4644), in a real browser over the main process's
 * answers: Project and each connected host in the heading's menu, the last source kept per project, a removed host
 * giving way to Project, folders listed only while still the one asked for, drops of at most 100 files, inline rename,
 * Copy public address refused without one, the switcher stepping aside while images are selected, and Add connector's
 * discovery and manual keys.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { AssetRecord, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-sources.test';
const DEV = 'http://preview.asset-sources.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const CSS = [
  'styles/tokens.css',
  'styles/reset.css',
  'styles/primitives.css',
  'styles/layout.css',
  'panels/AssetsPanel.css',
  'panels/media-hosts/MediaHosts.css'
]
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const THEME = JSON.stringify(findTheme(createStarterState('blank', 'Sources', false).site.themeId)).replace(/</g, '\\u003c');

const ENTRY = [
  `import ${src('renderer/src/lib/perf')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { resetMediaHosts } from ${src('renderer/src/lib/media-hosts')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'let root;',
  "const snapshot = (state, readOnly) => ({ workspaceKey: 'w', dir: '/project', state, revision: 1, readOnly: readOnly ? { reason: 'This project is open read-only.', canUnlock: false } : null, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  'window.mount = (state, readOnly) => {',
  '  resetMediaHosts();',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state, readOnly), pageId: state.site.homePageId, leftTab: 'assets', runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } }));',
  "  root = createRoot(document.getElementById('root'));",
  '  flushSync(() => root.render(h(AssetsPanel, { narrow: false })));',
  '};',
  'window.unmount = () => flushSync(() => root.unmount());'
].join('\n');

const BRIDGE = `
  window.perfRecords = [];
  window.answers = {};
  window.calls = {};
  window.builderPerf = { send: (record) => window.perfRecords.push(record) };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      (window.calls[path] ??= []).push(args);
      return Promise.resolve(window.answers[path]?.(...args));
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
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
        name: 'asset-sources',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The assets panel did not bundle');
  return chunk.code;
}

function library(): ProjectState {
  const state = createStarterState('blank', 'Sources', false);
  state.manifest.projectId = 'proj-1';
  const a: AssetRecord = {
    id: 'img-1',
    name: 'Picture',
    file: 'static/assets/img-1.png',
    mime: 'image/png',
    bytes: 2000,
    width: 96,
    height: 72,
    hash: 'img-1',
    kind: 'image',
    createdAt: '2026-01-01T00:00:01.000Z'
  };
  state.assets.assets[a.id] = a;
  return state;
}

const MEDIA = {
  id: 'mh_' + 'a'.repeat(24),
  provider: 'r2',
  label: 'media',
  publicBaseUrl: 'https://cdn.example.com/',
  accountId: 'b'.repeat(32),
  jurisdiction: 'default',
  bucket: 'media'
};
const PRIVATE = {
  id: 'mh_' + 'c'.repeat(24),
  provider: 'bunny',
  label: 'vault',
  publicBaseUrl: null,
  zone: 'vault',
  storageHost: 'storage.bunnycdn.com'
};

/** What the main process answers, set before the panel mounts: two hosts, and a folder listing by folder. */
const ANSWERS = `Object.assign(window.answers, {
  'project.mediaHosts': () => ({ ok: true, connections: window.hosts }),
  'project.mediaHostList': (r) => window.listing ? window.listing(r) : ({ ok: true, folder: r.folder, truncated: false,
    folders: r.folder ? [] : [{ key: 'clips/', name: 'clips' }],
    files: [{ key: r.folder + 'intro.mp4', name: 'intro.mp4', size: 2048, modified: null, url: r.id.startsWith('mh_a') ? 'https://cdn.example.com/' + r.folder + 'intro.mp4' : null }] }),
});`;

describe.skipIf(!browserInstalled)('the Assets source switcher and hosted media (#4644)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(hosts: unknown[], opts: { readOnly?: boolean; setup?: string } = {}) {
    const context: BrowserContext = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    const page = await context.newPage();
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="side-panel" style="width: 320px; height: 700px; display: flex; flex-direction: column"><div id="root" style="display: contents"></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await mount(page, hosts, opts);
    return { page, close: () => context.close() };
  }

  async function mount(page: Page, hosts: unknown[], opts: { readOnly?: boolean; setup?: string } = {}) {
    await page.evaluate(`window.hosts = ${JSON.stringify(hosts)}; ${ANSWERS} ${opts.setup ?? ''}`);
    await page.evaluate(([s, r]) => (globalThis as unknown as { mount(s: unknown, r: unknown): void }).mount(s, r), [
      library(),
      !!opts.readOnly
    ] as const);
  }

  const calls = <T>(page: Page, path: string) => page.evaluate<T>(`window.calls[${JSON.stringify(path)}] ?? []`);
  const choose = async (page: Page, name: RegExp | string) => {
    await page.getByTestId('asset-source').click();
    await page.getByRole('menuitemradio', { name }).click();
  };

  it('lists Project, each host and Add connector, shows the host chosen, and keeps it for the project', async () => {
    const { page, close } = await open([MEDIA, PRIVATE]);
    try {
      const source = page.getByTestId('asset-source');
      await expect.poll(() => source.getAttribute('aria-label')).toBe('Assets source: Project');
      await source.click();
      const menu = page.getByRole('menu');
      expect(await menu.getByRole('menuitemradio').allTextContents()).toEqual([
        expect.stringContaining('Project'),
        expect.stringContaining('media'),
        expect.stringContaining('vault')
      ]);
      expect(await menu.getByRole('menuitem', { name: /Add connector/ }).count()).toBe(1);
      await menu.getByRole('menuitemradio', { name: /media, Cloudflare R2/ }).click();
      await page.getByTestId('mh-list').waitFor();
      expect(await source.getAttribute('aria-label')).toBe('Assets source: media, Cloudflare R2');
      // The library's own head buttons step aside for the host's tools.
      expect(await page.locator('.asset-add').count()).toBe(0);
      expect(await page.evaluate<string | null>("localStorage.getItem('siteorigin.assets.source.proj-1')")).toBe(MEDIA.id);
      // Opened again, the panel shows the host kept for the project.
      await page.evaluate(() => (globalThis as unknown as { unmount(): void }).unmount());
      await mount(page, [MEDIA, PRIVATE]);
      await page.getByTestId('mh-list').waitFor();
      expect(await page.getByTestId('asset-source').getAttribute('aria-label')).toBe('Assets source: media, Cloudflare R2');
      // Project again forgets it.
      await choose(page, /Project/);
      await page.locator('#asset-section-tab-images').waitFor();
      expect(await page.evaluate<string | null>("localStorage.getItem('siteorigin.assets.source.proj-1')")).toBeNull();
    } finally {
      await close();
    }
  });

  it('shows Project when the host kept for the project is no longer connected, and forgets it', async () => {
    const { page, close } = await open([MEDIA]);
    try {
      await choose(page, /media/);
      await page.getByTestId('mh-list').waitFor();
      await page.evaluate(() => (globalThis as unknown as { unmount(): void }).unmount());
      await mount(page, []);
      await page.locator('#asset-section-tab-images').waitFor();
      await expect.poll(() => page.evaluate<string | null>("localStorage.getItem('siteorigin.assets.source.proj-1')")).toBeNull();
      expect(await page.getByTestId('asset-source').getAttribute('aria-label')).toBe('Assets source: Project');
    } finally {
      await close();
    }
  });

  it('shows a folder only while it is still the one asked for', async () => {
    const { page, close } = await open([MEDIA], {
      setup: `window.pending = []; window.listing = (r) => r.folder === 'clips/' ? new Promise((done) => window.pending.push(() => done({ ok: true, folder: 'clips/', truncated: false, folders: [], files: [{ key: 'clips/late.mp4', name: 'late.mp4', size: 1, modified: null, url: null }] }))) : ({ ok: true, folder: r.folder, truncated: true, folders: [{ key: 'clips/', name: 'clips' }], files: [{ key: 'top.jpg', name: 'top.jpg', size: 1, modified: null, url: 'https://cdn.example.com/top.jpg' }] });`
    });
    try {
      await choose(page, /media/);
      await page.getByTestId('mh-folder').click();
      // Back to the top before clips/ answers: its late answer is not shown over the top's.
      await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: 'media' }).click();
      await page.getByText('top.jpg').waitFor();
      await page.evaluate('window.pending.forEach((f) => f())');
      await page.waitForTimeout(50);
      expect(await page.getByText('late.mp4').count()).toBe(0);
      expect(await page.getByText('top.jpg').count()).toBe(1);
      expect(await page.getByTestId('mh-truncated').count()).toBe(1);
      // In clips/, its breadcrumb follows the host's.
      await page.getByTestId('mh-folder').click();
      await page.evaluate('window.pending.forEach((f) => f())');
      await page.getByText('late.mp4').waitFor();
      expect(await page.getByRole('navigation', { name: 'Folders' }).getByRole('button').allTextContents()).toEqual(['media', 'clips']);
    } finally {
      await close();
    }
  });

  it('uploads a drop of up to 100 files into the folder shown, refuses more, and takes none dropped on a preview', async () => {
    const { page, close } = await open([MEDIA], {
      setup: `window.answers['project.mediaHostUpload'] = () => ({ ok: true, results: [] }); window.answers['project.mediaHostPreview'] = () => new Promise(() => {});
      window.drop = (selector, count) => {
        const el = document.querySelector(selector);
        const dt = new DataTransfer();
        for (let i = 0; i < count; i++) dt.items.add(new File(['x'], 'f' + i + '.jpg', { type: 'image/jpeg' }));
        for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      };`
    });
    try {
      await choose(page, /media/);
      await page.getByTestId('mh-folder').click();
      await page.getByRole('navigation', { name: 'Folders' }).getByRole('button', { name: 'clips' }).waitFor();
      await page.getByTestId('mh-list').waitFor();
      const drop = (selector: string, n: number) => page.evaluate(`window.drop(${JSON.stringify(selector)}, ${n})`);
      await drop('[data-testid="mh-host"]', 101);
      await page.waitForTimeout(50);
      expect(await calls<unknown[]>(page, 'project.mediaHostUpload')).toHaveLength(0);
      await drop('[data-testid="mh-list"]', 2);
      await expect.poll(() => calls<unknown[]>(page, 'project.mediaHostUpload')).toHaveLength(1);
      const sent = await page.evaluate<Array<[{ id: string; folder: string; files: number }, string]>>(
        `window.calls['project.mediaHostUpload'].map(([r, o]) => [{ id: r.id, folder: r.folder, files: r.files.length }, o])`
      );
      expect(sent).toEqual([[{ id: MEDIA.id, folder: 'clips/', files: 2 }, 'w']]);
      // Once uploaded, the folder is listed again.
      const listsOfClips = () =>
        page.evaluate<number>(`window.calls['project.mediaHostList'].filter(([r]) => r.folder === 'clips/').length`);
      await expect.poll(listsOfClips).toBe(2);
      // A file dropped on a preview opened from the host is not uploaded behind it.
      await page.getByTestId('mh-file').locator('.mh-open').click();
      await page.getByTestId('mh-preview').waitFor();
      await drop('[data-testid="mh-preview"]', 1);
      await page.waitForTimeout(50);
      expect(await calls<unknown[]>(page, 'project.mediaHostUpload')).toHaveLength(1);
    } finally {
      await close();
    }
  });

  it('renames a file in place, and refuses Copy public address for a host without one', async () => {
    const { page, close } = await open([MEDIA, PRIVATE], {
      setup: `window.answers['project.mediaHostRename'] = () => ({ ok: true });`
    });
    try {
      await choose(page, /media/);
      await page.getByTestId('mh-file-menu').click();
      await page.getByRole('menuitem', { name: /^Rename/ }).click();
      const input = page.getByTestId('mh-name-input');
      expect(
        await input.evaluate((e) => [
          (e as unknown as { selectionStart: number }).selectionStart,
          (e as unknown as { selectionEnd: number }).selectionEnd
        ])
      ).toEqual([0, 5]);
      await input.fill('welcome.mp4');
      await input.press('Enter');
      await expect
        .poll(() => calls<unknown[]>(page, 'project.mediaHostRename'))
        .toEqual([[{ id: MEDIA.id, key: 'intro.mp4', name: 'welcome.mp4' }, 'w']]);
      await choose(page, /vault/);
      await page.getByTestId('mh-file-menu').click();
      expect(await page.getByRole('menuitem', { name: /Copy public address/ }).getAttribute('aria-disabled')).toBe('true');
    } finally {
      await close();
    }
  });

  it('keeps a read-only project’s host to browsing', async () => {
    const { page, close } = await open([MEDIA], { readOnly: true });
    try {
      await choose(page, /media/);
      await page.getByTestId('mh-list').waitFor();
      expect(await page.getByTestId('mh-upload').isDisabled()).toBe(true);
      expect(await page.getByTestId('mh-new-folder').isDisabled()).toBe(true);
      await page.getByTestId('mh-file-menu').click();
      expect(await page.getByRole('menuitem', { name: /^Rename/ }).getAttribute('aria-disabled')).toBe('true');
      expect(await page.getByRole('menuitem', { name: /Copy public address/ }).getAttribute('aria-disabled')).toBeNull();
    } finally {
      await close();
    }
  });

  it('steps aside while images are selected for a group, which pick from the library alone', async () => {
    const { page, close } = await open([MEDIA]);
    try {
      await page.getByTestId('asset-source').waitFor();
      await page.locator('.asset-select').click();
      expect(await page.getByTestId('asset-source').count()).toBe(0);
      expect(await page.locator('.asset-head h3').textContent()).toBe('Assets');
    } finally {
      await close();
    }
  });

  it('connects a bucket found with a token, and an S3 bucket by its keys', async () => {
    const saved = { ...MEDIA, id: 'mh_' + 'd'.repeat(24), label: 'found' };
    const { page, close } = await open([], {
      setup: `Object.assign(window.answers, {
        'project.mediaHostDiscover': () => ({ ok: true, candidates: [{ candidate: 'mc_${'e'.repeat(24)}', provider: 'r2', label: 'found', accountName: 'Acme', publicBaseUrl: 'https://cdn.example.com/' }] }),
        'project.mediaHostSave': () => ({ ok: true, connection: ${JSON.stringify(saved)} })
      });`
    });
    try {
      await page.getByTestId('asset-source').click();
      await page.getByRole('menuitem', { name: /Add connector/ }).click();
      await page.getByTestId('mh-token').fill('cf-token');
      await page.getByTestId('mh-submit').click();
      await page.getByRole('radio', { name: /found in Acme/ }).waitFor();
      expect(await page.getByTestId('mh-publicUrl').inputValue()).toBe('https://cdn.example.com/');
      expect(await calls<unknown[]>(page, 'project.mediaHostDiscover')).toEqual([[{ provider: 'r2', token: 'cf-token' }, 'w']]);
      await page.getByTestId('mh-submit').click();
      await page.getByTestId('mh-list').waitFor();
      expect(await calls<unknown[]>(page, 'project.mediaHostSave')).toEqual([
        [{ draft: { kind: 'candidate', candidate: `mc_${'e'.repeat(24)}`, publicBaseUrl: 'https://cdn.example.com/' } }, 'w']
      ]);
      expect(await page.getByTestId('asset-source').getAttribute('aria-label')).toBe('Assets source: found, Cloudflare R2');

      await page.getByTestId('asset-source').click();
      await page.getByRole('menuitem', { name: /Add connector/ }).click();
      await page.getByRole('radio', { name: 'S3-compatible storage' }).click();
      await page.getByTestId('mh-endpoint').fill('https://s3.example.com');
      await page.getByTestId('mh-region').fill('us-east-1');
      await page.getByTestId('mh-bucket').fill('media');
      await page.getByTestId('mh-accessKeyId').fill('AKID');
      await page.getByTestId('mh-secretAccessKey').fill('secret');
      await page.getByTestId('mh-submit').click();
      await expect.poll(() => calls<unknown[]>(page, 'project.mediaHostSave')).toHaveLength(2);
      expect((await calls<Array<[{ draft: unknown }]>>(page, 'project.mediaHostSave'))[1][0].draft).toEqual({
        kind: 's3',
        endpoint: 'https://s3.example.com',
        region: 'us-east-1',
        bucket: 'media',
        addressing: 'path',
        accessKeyId: 'AKID',
        secretAccessKey: 'secret',
        publicBaseUrl: null
      });
    } finally {
      await close();
    }
  });
});
