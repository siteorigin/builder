/**
 * Import WordPress site on Welcome (#3698): the entry chooses a file and opens New project for it, a WordPress
 * export dropped on Welcome does the same, a project ZIP file dropped there still opens as a project, and a ZIP file
 * that is neither is refused with the main process's message. Once the new project is open, its review of the export
 * opens, into the site's pages. Import website folder (#4562) does the same for a plain website's folder. The real
 * App and Welcome run in a real browser, over a stand-in for the preload.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// Imported only so a change to these reaches this test through the import graph (test:changed runs the tests a branch's
// changes reach).
import '../../src/renderer/src/Welcome.tsx?raw';
import '../../src/renderer/src/lib/wordpress-start.ts?raw';
import '../../src/renderer/src/lib/wordpress-start-pending.ts?raw';
import '../../src/renderer/src/components/ProjectDialogs.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());

type Dom = { calls: unknown[]; main: { answer(name: string, r: unknown): void }; so: Record<string, (...x: unknown[]) => unknown> };
const SITE = 'http://welcome-wordpress.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { App, openSnapshot } from ${renderer('App')};`,
  `import { getState, setState } from ${renderer('store')};`,
  `import { useWordPressStart } from ${renderer('lib/wordpress-start')};`,
  "createRoot(document.getElementById('root')).render(h(App));",
  // The editor's own code never loads here (see the bundle): a stand-in mounts its hand-off as the editor does.
  'function EditorStandIn() { useWordPressStart(); return null; }',
  'window.so = {',
  "  packsReady: (ready = true) => setState({ packs: { ready, refused: [], userDir: '', devDirs: [] } }),",
  '  set: (p) => setState(p),',
  '  setPlatform: (platform) => { window.builder.platform = platform; },',
  '  modal: () => { const m = getState().modal; return m && { kind: m.kind, opening: m.opening ?? null, target: m.target ?? null, preview: m.preview?.id ?? null }; },',
  '  pending: () => getState().wordpressImport,',
  '  asking: () => getState().modal?.password ?? null,',
  "  mountEditor: () => createRoot(document.getElementById('editor-root')).render(h(EditorStandIn)),",
  '  removedRecent: () => getState().removedRecent,',
  "  openSnapshot: (workspaceKey) => openSnapshot({ workspaceKey, dir: '/sites/riverside', revision: 1, runtime: { state: 'idle' }, localState: {}, state: { manifest: {}, site: { name: 'Riverside Bakery', homePageId: 'home' }, pages: { home: {} }, components: {}, tokens: {}, assets: { assets: {} }, collections: {} }, missingAssets: [] })",
  '};'
].join('\n');

/** The preload: no recent projects, and the calls the test answers. Anything else is never answered. */
const BRIDGE = `
  window.calls = [];
  const answers = {};
  const ask = (name, args) => {
    window.calls.push([name, ...args]);
    return new Promise((resolve) => (answers[name] = resolve));
  };
  window.main = { answer: (name, r) => answers[name](r) };
  const never = () => new Promise(() => {});
  const ns = (impl) => new Proxy(impl, { get: (t, k) => (k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : () => never()) });
  window.builder = new Proxy(
    {
      platform: 'darwin',
      on: () => () => {},
      pathForFile: (file) => '/drops/' + file.name,
      menuReady() {},
      menuReceived() {},
      menuDialogState() {},
      leaveResult() {},
      setPreviewScheme() {},
      project: ns({
        feed: async () => null,
        reviewContentImport: (opening, target, source) => ask('reviewContentImport', [opening, target, source]),
        cancelPostImport: async (id) => void window.calls.push(['cancelPostImport', id]),
        forgetBackupPassword: async (id) => void window.calls.push(['forgetBackupPassword', id])
      }),
      app: ns({ info: async () => ({ dev: false }) }),
      dialogs: ns({ defaultProjectsFolder: async () => '/sites' }),
      projects: ns({
        recents: async () => [],
        warm: async () => {},
        websiteTools: async () => 'local',
        open: (dir, opts) => ask('open', [dir ?? null, opts ?? null]),
        chooseWordPress: () => ask('chooseWordPress', []),
        chooseWebsiteFolder: () => ask('chooseWebsiteFolder', []),
        discardWordPressStart: (opening) => ask('discardWordPressStart', [opening])
      })
    },
    { get: (t, k) => (k in t ? t[k] : typeof k === 'symbol' || k === 'then' ? undefined : ns({})) }
  );
`;

const css = [...['tokens', 'reset', 'primitives', 'layout'].map((n) => `styles/${n}.css`), 'Welcome.css', 'components/ProjectDialogs.css']
  .map((n) => readFileSync(resolve('src/renderer/src', n), 'utf8'))
  .join('\n');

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
        name: 'welcome-wordpress',
        enforce: 'pre',
        resolveId: (id, importer) => {
          if (id === '\0entry') return id;
          if (importer && /editor-module$/.test(id)) return '\0editor';
          return id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null;
        },
        load: (id) =>
          id === '\0entry'
            ? ENTRY
            : id === '\0editor'
              ? 'export const editorModule = () => null; export const loadEditor = () => new Promise(() => {});'
              : id === '\0empty'
                ? ''
                : null
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The app did not bundle');
  return chunk.code;
}

const EXPORT = { path: '/drops/riverside.xml', file: 'riverside.xml', siteName: 'Riverside Bakery' };

describe.skipIf(!browserInstalled)('starting a new project from a WordPress site on Welcome (#3698)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}</style><style>${css}</style><body><div id="root"></div><div id="editor-root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await entry().waitFor();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  // The rail's Import row, named for what it does under the Import heading.
  const entry = () => page.getByRole('button', { name: 'Import WordPress site…', exact: true });
  const calls = (name: string) =>
    page.evaluate((n) => (globalThis as unknown as Dom).calls.filter((c) => Array.isArray(c) && c[0] === n), name);
  const answer = (name: string, r: unknown) =>
    page.evaluate(([n, a]) => (globalThis as unknown as Dom).main.answer(n as string, a), [name, r] as const);
  const so = <T>(fn: string, ...args: unknown[]) =>
    page.evaluate(([f, a]) => (globalThis as unknown as Dom).so[f as string](...(a as unknown[])) as T, [fn, args] as const);
  const newProject = () => page.getByRole('dialog', { name: 'New project from WordPress' });

  /** Drag `names` onto Welcome and drop them on the cue. */
  const drop = async (names: string[]) => {
    const dataTransfer = await page.evaluateHandle(`(() => {
      const dt = new DataTransfer();
      for (const name of ${JSON.stringify(names)}) dt.items.add(new File(['x'], name));
      return dt;
    })()`);
    await page.dispatchEvent('.welcome-main', 'dragenter', { dataTransfer, bubbles: true, cancelable: true });
    await page.locator('.welcome-drop').waitFor();
    await page.dispatchEvent('.welcome-drop', 'drop', { dataTransfer, bubbles: true, cancelable: true });
  };

  // The theme packs this stand-in never loads keep New project on its loading state, under its own title; the form
  // itself (the file named, the site's name suggested) is driven in tests/e2e/wordpress-start.mjs.
  it('offers Import WordPress site, which chooses a file and opens New project from WordPress for it', async () => {
    await entry().click();
    await expect.poll(() => calls('chooseWordPress')).toHaveLength(1);
    // Busy while the chooser is up: nothing else starts meanwhile.
    expect(await entry().isDisabled()).toBe(true);
    await answer('chooseWordPress', { ok: true, wordpress: EXPORT });
    await newProject().waitFor();
    expect(await entry().isDisabled()).toBe(false);
    // Closed, it is plain New project again next time, and nothing was opened.
    await page.keyboard.press('Escape');
    await expect.poll(() => newProject().count()).toBe(0);
    // Focus is back on the entry that opened it.
    await expect
      .poll(() =>
        entry().evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement)
      )
      .toBe(true);
    await page.keyboard.press('Meta+n');
    await page.getByRole('dialog', { name: 'New project', exact: true }).waitFor();
    expect(await calls('open')).toEqual([]);
  });

  it('names the kinds of file and where to get one before anything is chosen, and starts from the File menu (#4201)', async () => {
    // The rail's row is one line, as the rail's commands are (#5458); its description (said by a screen reader, shown
    // in its tooltip on hover and keyboard focus) names the kinds in full and where to get one.
    const text = (await entry().innerText()).replace(/\s+/g, ' ');
    expect(text).toBe('WordPress site…');
    const described = (await entry().getAttribute('aria-description')) ?? '';
    expect(described).toContain('database dump (.sql or .sql.gz)');
    expect(described).toContain('Duplicator');
    expect(described).toContain('All-in-One WP Migration');
    expect(described).toContain('Tools → Export');
    expect(await calls('chooseWordPress')).toHaveLength(0);
    await page.evaluate(() =>
      (globalThis as unknown as { dispatchEvent: (e: unknown) => void }).dispatchEvent(
        new (globalThis as unknown as { CustomEvent: new (t: string, o: unknown) => unknown }).CustomEvent('builder-command', {
          detail: 'start-from-wordpress'
        })
      )
    );
    await expect.poll(() => calls('chooseWordPress')).toHaveLength(1);
    await answer('chooseWordPress', { ok: false });
  });

  it('says why a chosen file isn’t a WordPress site, and opens nothing', async () => {
    await entry().click();
    await expect.poll(() => calls('chooseWordPress')).toHaveLength(1);
    await answer('chooseWordPress', { ok: false, message: '“notes.pdf” looks like a PDF document.' });
    await expect.poll(() => page.getByText('“notes.pdf” looks like a PDF document.').count()).toBe(1);
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await entry().isDisabled()).toBe(false);
  });

  it('opens New project for a WordPress export dropped on Welcome', async () => {
    await so('packsReady');
    await drop(['riverside.xml']);
    await expect.poll(() => calls('open')).toEqual([['open', '/drops/riverside.xml', { dropped: true }]]);
    // Themes going again stand in for a form this page can't draw (above).
    await so('packsReady', false);
    await answer('open', { ok: false, wordpress: EXPORT });
    await newProject().waitFor();
  });

  it('still opens a project ZIP file dropped on Welcome as a project', async () => {
    await so('packsReady');
    await drop(['cafe-source.zip']);
    await expect.poll(() => calls('open')).toEqual([['open', '/drops/cafe-source.zip', { dropped: true }]]);
    await answer('open', {
      ok: false,
      needsTrust: {
        dir: '/sites/cafe',
        name: 'Cafe',
        reason: 'unpacked',
        summary: { pages: 3, codeComponents: 0, endpoints: 0, converters: 0, headCode: 'none', packages: 0 }
      }
    });
    await page.getByRole('dialog', { name: 'Trust this project?' }).waitFor();
    expect(await newProject().count()).toBe(0);
  });

  it('says what Welcome takes for a ZIP file that is neither a project nor a WordPress site', async () => {
    await so('packsReady');
    await drop(['photos.zip']);
    await expect.poll(() => calls('open')).toHaveLength(1);
    const message =
      'That ZIP file is neither a SiteOrigin Studio project nor a WordPress site. Welcome opens a SiteOrigin Studio project (its folder or ZIP file), and starts a new project from a WordPress export, a database dump (.sql or .sql.gz), or a Duplicator (.zip or .daf) or All-in-One WP Migration (.wpress) backup.';
    await answer('open', { ok: false, message });
    await expect.poll(() => page.getByText(message).count()).toBe(1);
    expect(await newProject().count()).toBe(0);
  });

  const SITE_FOLDER = { path: '/drops/riverside-site', folder: 'riverside-site', siteName: 'Riverside Bakery' };
  const fromWebsite = () => page.getByRole('dialog', { name: 'New project from a website' });

  it('offers Import website folder, which chooses a folder and opens New project from a website for it, as a drop does (#4562)', async () => {
    const start = page.getByRole('button', { name: 'Import website folder…', exact: true });
    // One line, its kind of site in its description (#5458), named for what it does under the Import heading.
    expect((await start.innerText()).replace(/\s+/g, ' ')).toBe('Website folder…');
    expect(await start.getAttribute('aria-description')).toContain('plain HTML site');
    await start.click();
    await expect.poll(() => calls('chooseWebsiteFolder')).toHaveLength(1);
    expect(await start.isDisabled()).toBe(true);
    // Anything else is said, and nothing opens.
    await answer('chooseWebsiteFolder', { ok: false, message: '“notes” isn’t a website’s folder.' });
    await expect.poll(() => page.getByText('“notes” isn’t a website’s folder.').count()).toBe(1);
    expect(await fromWebsite().count()).toBe(0);
    await start.click();
    await expect.poll(() => calls('chooseWebsiteFolder')).toHaveLength(2);
    await answer('chooseWebsiteFolder', { ok: true, website: SITE_FOLDER });
    await fromWebsite().waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => fromWebsite().count()).toBe(0);
    // The File menu starts it too.
    await page.evaluate(() =>
      (globalThis as unknown as { dispatchEvent: (e: unknown) => void }).dispatchEvent(
        new (globalThis as unknown as { CustomEvent: new (t: string, o: unknown) => unknown }).CustomEvent('builder-command', {
          detail: 'start-from-website-folder'
        })
      )
    );
    await expect.poll(() => calls('chooseWebsiteFolder')).toHaveLength(3);
    await answer('chooseWebsiteFolder', { ok: false });
    // Dropped on Welcome, a website's folder opens New project for it.
    await so('packsReady');
    await drop(['riverside-site']);
    await expect.poll(() => calls('open')).toEqual([['open', '/drops/riverside-site', { dropped: true }]]);
    await so('packsReady', false);
    await answer('open', { ok: false, website: SITE_FOLDER });
    await fromWebsite().waitFor();
    expect(await newProject().count()).toBe(0);
  });

  it('gives a Webflow export’s pages one instruction, the folder its chooser takes (#6242)', async () => {
    await page.getByRole('button', { name: 'More ways to import…' }).click();
    const guide = page.getByRole('dialog', { name: 'More ways to import' });
    await guide.getByRole('button', { name: /^Webflow/ }).click();
    const way = guide.locator('.import-route-way', { hasText: 'Its pages, from a ZIP of its code' });
    expect(await way.locator('.import-route-note').innerText()).toBe('For its ZIP file, unzip it first, then choose the folder it makes.');
    // Nothing beside it says to hand over the ZIP file itself, which this chooser can't take.
    expect(await way.innerText()).not.toMatch(/as it is|import the zip/i);
    expect(await way.getByRole('button').allInnerTexts()).toEqual(['Choose the folder…']);
  });

  it('reads a website’s folder once its project is open, and shows its review only as a website’s (#4562)', async () => {
    await so('mountEditor');
    await so('set', { wordpressImport: { path: SITE_FOLDER.path, opening: '/sites/riverside#2', kind: 'static-site' } });
    await so('openSnapshot', '/sites/riverside#2');
    await expect
      .poll(() => calls('reviewContentImport'))
      .toEqual([['reviewContentImport', '/sites/riverside#2', { collectionId: null, pages: true }, { path: SITE_FOLDER.path }]]);
    // A folder that reads as anything else since it was chosen: its review is let go of.
    await answer('reviewContentImport', { ok: true, kind: 'posts', preview: { id: 'review-1', kind: 'markdown' } });
    await expect.poll(() => calls('cancelPostImport')).toEqual([['cancelPostImport', 'review-1']]);
    expect(await so('modal')).toBeNull();
    await so('set', { wordpressImport: { path: SITE_FOLDER.path, opening: '/sites/riverside#3', kind: 'static-site' } });
    await so('openSnapshot', '/sites/riverside#3');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(2);
    await answer('reviewContentImport', { ok: true, kind: 'posts', preview: { id: 'review-2', kind: 'static-site' } });
    await expect
      .poll(() => so('modal'))
      .toEqual({ kind: 'post-import', opening: '/sites/riverside#3', target: { collectionId: null, pages: true }, preview: 'review-2' });
    expect(await so('pending')).toBeNull();
    // A folder swapped for a backup asking for its password: let go of, never handed to Import.
    await so('set', { modal: null, wordpressImport: { path: SITE_FOLDER.path, opening: '/sites/riverside#5', kind: 'static-site' } });
    await so('openSnapshot', '/sites/riverside#5');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(3);
    await answer('reviewContentImport', { ok: false, password: { id: 'pw-1', name: 'backup.zip', wrong: false } });
    await expect.poll(() => calls('forgetBackupPassword')).toEqual([['forgetBackupPassword', 'pw-1']]);
    expect(await so('modal')).toBeNull();
    expect(await so('pending')).toBeNull();
    // One that can't be read says so as a website folder's.
    await so('set', { modal: null, wordpressImport: { path: SITE_FOLDER.path, opening: '/sites/riverside#4', kind: 'static-site' } });
    await so('openSnapshot', '/sites/riverside#4');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(4);
    await answer('reviewContentImport', { ok: false, message: 'It has no web pages.' });
    await expect
      .poll(() => page.getByText('The project was made, but its website folder couldn’t be read. It has no web pages.').count())
      .toBe(1);
  });

  const PREVIEW = { id: 'review-1', kind: 'wordpress' };

  it('reads the export once the project it made is open in the editor, and shows its review into the site’s pages', async () => {
    // Made as opening #2: the project open before it never takes it.
    await so('set', { wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#2' } });
    await so('openSnapshot', '/sites/old#1');
    await so('openSnapshot', '/sites/riverside#2');
    // Nothing is read before the editor is there.
    await page.waitForTimeout(100);
    expect(await calls('reviewContentImport')).toEqual([]);
    await so('mountEditor');
    await expect
      .poll(() => calls('reviewContentImport'))
      .toEqual([['reviewContentImport', '/sites/riverside#2', { collectionId: null, pages: true }, { path: EXPORT.path }]]);
    await answer('reviewContentImport', { ok: true, kind: 'posts', preview: PREVIEW });
    await expect
      .poll(() => so('modal'))
      .toEqual({ kind: 'post-import', opening: '/sites/riverside#2', target: { collectionId: null, pages: true }, preview: 'review-1' });
    expect(await so('pending')).toBeNull();
    expect(await calls('cancelPostImport')).toEqual([]);
  });

  it('never reads the export in a project opened before the one it was made for, nor for one that has replaced it', async () => {
    await so('mountEditor');
    await so('set', { wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#2' } });
    await so('openSnapshot', '/sites/other#3');
    await page.waitForTimeout(100);
    expect(await calls('reviewContentImport')).toEqual([]);
    // Replaced while it is read: its review is let go of, and nothing is shown.
    await so('openSnapshot', '/sites/riverside#2');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(1);
    await so('openSnapshot', '/sites/riverside#4');
    await answer('reviewContentImport', { ok: true, kind: 'posts', preview: PREVIEW });
    await expect.poll(() => calls('cancelPostImport')).toEqual([['cancelPostImport', 'review-1']]);
    expect(await so('modal')).toBeNull();
    expect(await so('pending')).toBeNull();
  });

  it('reads the export again once a dialog that came up while it was read has closed, and lets go of one that is no WordPress site’s', async () => {
    await so('mountEditor');
    await so('set', { modal: { kind: 'settings' }, wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#2' } });
    await so('openSnapshot', '/sites/riverside#2');
    await page.waitForTimeout(100);
    expect(await calls('reviewContentImport')).toEqual([]);
    await so('set', { modal: null });
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(1);
    // Settings opened while it was read: that review is let go of, Settings stays, and the export waits.
    await so('set', { modal: { kind: 'settings' } });
    await answer('reviewContentImport', { ok: true, kind: 'posts', preview: PREVIEW });
    await expect.poll(() => calls('cancelPostImport')).toEqual([['cancelPostImport', 'review-1']]);
    expect((await so<{ kind: string }>('modal')).kind).toBe('settings');
    expect(await so('pending')).toEqual({ path: EXPORT.path, opening: '/sites/riverside#2' });
    // Settings closed: it is read again, and this review shows.
    await so('set', { modal: null });
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(2);
    await answer('reviewContentImport', { ok: true, kind: 'posts', preview: { id: 'review-2', kind: 'wordpress' } });
    await expect
      .poll(() => so<{ kind: string; preview: string }>('modal').then((m) => m && `${m.kind}:${m.preview}`))
      .toBe('post-import:review-2');
    expect(await so('pending')).toBeNull();

    // A file swapped for a folder of Markdown posts since it was chosen: its review is let go of.
    await so('set', { modal: null, wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#3' } });
    await so('openSnapshot', '/sites/riverside#3');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(3);
    await answer('reviewContentImport', { ok: true, kind: 'posts', preview: { id: 'review-3', kind: 'markdown' } });
    await expect
      .poll(() => calls('cancelPostImport'))
      .toEqual([
        ['cancelPostImport', 'review-1'],
        ['cancelPostImport', 'review-3']
      ]);
    expect(await so('modal')).toBeNull();
    expect(await so('pending')).toBeNull();
  });

  it('reads the export again when another read took its place, and not when the author cancelled it', async () => {
    await so('mountEditor');
    await so('set', { wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#2' } });
    await so('openSnapshot', '/sites/riverside#2');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(1);
    // Import, asked for meanwhile, took its place: the main process answers it with nothing to say.
    await answer('reviewContentImport', { ok: false });
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(2);
    await answer('reviewContentImport', { ok: true, kind: 'posts', preview: PREVIEW });
    await expect.poll(() => so<{ kind: string }>('modal').then((m) => m?.kind)).toBe('post-import');
  });

  it('says why the export couldn’t be read, leaving the project as it was made', async () => {
    await so('mountEditor');
    await so('set', { wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#2' } });
    await so('openSnapshot', '/sites/riverside#2');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(1);
    await answer('reviewContentImport', { ok: false, message: '“riverside.xml” is not a WordPress export.' });
    await expect
      .poll(() =>
        page.getByText('its WordPress site couldn’t be read. “riverside.xml” is not a WordPress export.', { exact: false }).count()
      )
      .toBe(1);
    expect(await so('pending')).toBeNull();
    expect(await so('modal')).toBeNull();
  });

  /** The project made for a site that couldn't be read, its review failed, with Delete project offered in the toast. */
  async function failedStart() {
    await so('mountEditor');
    await so('set', { wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#2' } });
    await so('openSnapshot', '/sites/riverside#2');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(1);
    await answer('reviewContentImport', { ok: false, message: '“cut.daf” is a Duplicator backup that is damaged, so it can’t be read.' });
    const offer = page.getByRole('button', { name: 'Delete project' });
    await expect.poll(() => offer.count()).toBe(1);
    await offer.click();
    const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'));
    await expect.poll(() => dialog.getByText('Delete this project?').count()).toBe(1);
    await expect.poll(() => dialog.getByText('Riverside Bakery').count()).toBeGreaterThan(0);
    return dialog;
  }

  it('offers to delete the project made for a site that couldn’t be read, and deletes nothing when it is kept (#4106)', async () => {
    const dialog = await failedStart();
    await dialog.getByRole('button', { name: 'Keep project' }).click();
    await expect.poll(() => dialog.count()).toBe(0);
    expect(await calls('discardWordPressStart')).toHaveLength(0);
    expect(await so('removedRecent')).toBeNull();
  });

  it('deletes nothing when the question is dismissed (#4106)', async () => {
    const dialog = await failedStart();
    await page.keyboard.press('Escape');
    await expect.poll(() => dialog.count()).toBe(0);
    expect(await calls('discardWordPressStart')).toHaveLength(0);
  });

  it.each([
    ['darwin', 'Trash'],
    ['win32', 'Recycle Bin']
  ])('deletes only the project made for an unreadable site and names where to recover it on %s (#4106)', async (platform, trash) => {
    await so('setPlatform', platform);
    const dialog = await failedStart();
    expect(await dialog.innerText()).toContain(`Its folder moves to the ${trash}`);
    await dialog.getByRole('button', { name: 'Delete project' }).click();
    await expect.poll(() => calls('discardWordPressStart')).toEqual([['discardWordPressStart', '/sites/riverside#2']]);
    await answer('discardWordPressStart', { ok: true });
    // Welcome reads Recent projects again without it.
    await expect.poll(() => so('removedRecent')).toEqual({ dir: '/sites/riverside' });
    await expect.poll(() => page.getByText(`The project was moved to the ${trash}.`).count()).toBe(1);
  });

  it('hands a backup protected by a password to Import, which asks for it, or lets it go and reads it again once the editor is free (#3709)', async () => {
    await so('mountEditor');
    await so('set', { wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#2' } });
    await so('openSnapshot', '/sites/riverside#2');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(1);
    const ask = { id: 'ask-1', name: 'riverside.wpress', wrong: false };
    await answer('reviewContentImport', { ok: false, password: ask });
    // Import opens into the site's pages, asking for the password: nothing is read again, and nothing is waited for.
    await expect.poll(() => so<{ kind: string }>('modal').then((m) => m?.kind)).toBe('import');
    expect(await so('modal')).toMatchObject({ kind: 'import', opening: '/sites/riverside#2', target: { collectionId: null, pages: true } });
    expect(await so('asking')).toEqual(ask);
    expect(await so('pending')).toBeNull();
    expect(await calls('forgetBackupPassword')).toEqual([]);

    // Something else on screen when it asks: it is let go of, and read again once that has closed.
    await so('set', { modal: null, wordpressImport: { path: EXPORT.path, opening: '/sites/riverside#3' } });
    await so('openSnapshot', '/sites/riverside#3');
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(2);
    await so('set', { modal: { kind: 'settings' } });
    await answer('reviewContentImport', { ok: false, password: { ...ask, id: 'ask-2' } });
    await expect.poll(() => calls('forgetBackupPassword')).toEqual([['forgetBackupPassword', 'ask-2']]);
    expect(await so('pending')).toEqual({ path: EXPORT.path, opening: '/sites/riverside#3' });
    await so('set', { modal: null });
    await expect.poll(() => calls('reviewContentImport')).toHaveLength(3);
  });
});
