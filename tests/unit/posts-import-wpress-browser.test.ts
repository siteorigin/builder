/**
 * An All-in-One WP Migration backup imported in a real browser (#3703): dropped on the real Import dialog, it is read
 * by the real controller and import reader (in this process, over a stand-in for the preload bridge), its review shows
 * what the backup holds, and Import brings in its posts, pages and pictures. A backup the import doesn't cover is
 * refused in the dialog, saying why. A backup of a WordPress network offers its sites first, and brings the one chosen
 * alone (#3710). One protected by a password asks for it in the dialog (#3709), again after a wrong one, and is let
 * go of when the author cancels.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));
// The import reader, read here rather than in its own process, as worker.ts dispatches a backup.
vi.mock('../../src/main/posts-import/process', async () => {
  const { readWordPress } = await import('../../src/main/posts-import/wxr');
  const { readWpressBackup } = await import('../../src/main/posts-import/wpress-backup');
  type Options = import('../../src/main/posts-import/client').ReadOptions;
  const read = async (
    _kind: string,
    file: string,
    pages: never,
    known: never,
    withPages?: boolean,
    postTypes?: string[],
    opts: Options = {}
  ) =>
    structuredClone(
      opts.backup?.format === 'wpress'
        ? await readWpressBackup(
            file,
            pages,
            undefined,
            known,
            withPages,
            postTypes,
            opts.onProgress,
            opts.keeping,
            opts.backup.stamp,
            opts.signal,
            opts.backup.site,
            opts.password
          )
        : await readWordPress(file, pages, undefined, known, withPages, postTypes, opts.onProgress, opts.keeping)
    );
  // An archive's pictures, opened here rather than in the import reader's process (#4283).
  const archivePictures = {
    open: async (...a: Parameters<typeof import('../../src/main/posts-import/pictures').openPictures>) =>
      (await import('../../src/main/posts-import/pictures')).openPictures(...a),
    stop: () => undefined
  };
  return { postReader: { read, stop: () => undefined }, archivePictures, stopPostReads: () => undefined };
});

const { Controller } = await import('../../src/main/controller');
const { partOf } = await import('./controller-parts');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const sharp = (await import('sharp')).default;
const { encryptedPackage, networkFiles, siteFiles, wpress } = await import('./fixtures/wpress');

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://wpress-import.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ImportDialog, openImport } from ${src('renderer/src/panels/ImportDialog')};`,
  `import { PostImportReviewModal } from ${src('renderer/src/panels/PostImportReview')};`,
  `import { ImportSiteDialog } from ${src('renderer/src/panels/ImportSiteDialog')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { cancelPostRead } from ${src('renderer/src/lib/post-read')};`,
  // The editor's own dialogs (Editor.tsx), over a project as the controller has it, with Import opened from Posts.
  'window.mount = (snapshot) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot, pageId: snapshot.state.site.homePageId, leftTab: 'posts' }));",
  '  const Host = () => { const m = useStore((s) => s.modal); return m && m.kind === "import" ? h(ImportDialog, { key: m.id, id: m.id, opening: m.opening, target: m.target, opener: m.opener, password: m.password }) : m && m.kind === "import-site" ? h(ImportSiteDialog, { key: m.id, id: m.id, opening: m.opening, choice: m.choice, target: m.target, opener: m.opener }) : m && m.kind === "post-import" ? h(PostImportReviewModal, { key: m.preview.id, preview: m.preview, opening: m.opening, target: m.target }) : null; };',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(Host), h(ConfirmHost))));",
  '  openImport({ collectionId: null }, snapshot.workspaceKey, null);',
  '};',
  'window.so = {',
  '  modal: () => { const m = useStore.getState().modal; return m ? m.kind : null; },',
  '  choice: () => { const m = useStore.getState().modal; return m && m.kind === "import-site" ? m.choice.id : null; },',
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  // Everything the editor holds, as text: what it keeps of a backup's password (#3709) would be in it.
  '  held: () => JSON.stringify(useStore.getState(), (k, v) => (typeof v === "function" || (typeof HTMLElement !== "undefined" && v instanceof HTMLElement) ? undefined : v)),',
  // The project being left (a Quit with changes not saved), or stayed in.
  '  leave: (on) => useStore.setState({ leaving: on }),',
  // A read under way as the status bar shows it, which its Cancel ends.
  '  reading: (opening, requestId) => useStore.setState({ postRead: { opening, requestId, kind: "wordpress", name: "network.wpress", progress: { phase: "database", done: 1, total: 2 } } }),',
  '  cancelRead: () => cancelPostRead(),',
  // A file dropped on Import, which the bridge gives the path on this computer of.
  '  drop: (name) => { const dt = new DataTransfer(); dt.items.add(new File(["x"], name)); const el = document.querySelector("[data-testid=import-drop]"); for (const type of ["dragenter", "dragover", "drop"]) el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })); }',
  '};'
].join('\n');

/** The preload bridge: the import's calls go to the controller in the test's process (`main`); anything else is a no-op. */
const BRIDGE = `
  const forwarded = new Set(['project.reviewContentImport', 'project.chooseImportSite', 'project.unlockBackup', 'project.forgetBackupPassword', 'project.commitPostImport', 'project.cancelPostImport', 'project.refreshPostImport', 'project.snapshot']);
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (forwarded.has(path) ? window.main(path, JSON.stringify(args)).then((r) => (r === undefined ? undefined : JSON.parse(r))) : path === 'pathForFile' ? window.dropped[args[0].name] ?? '' : path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)]))
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'wpress-import',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The dialogs did not bundle');
  return chunk.code;
}

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-wpress-browser-${name}-`)));
  dirs.push(d);
  return d;
};
const jpeg = (r: number) =>
  sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 80, b: 60 } } })
    .jpeg()
    .toBuffer();

describe.skipIf(!browserInstalled)('importing an All-in-One WP Migration backup in the Import dialog (#3703)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let c: InstanceType<typeof Controller>;
  /** Holds a chosen site's read's answer, once read, from the page until it resolves. */
  let held: Promise<void> | undefined;
  /** The ID the page named its last read of a site by. */
  let readId: string | undefined;
  /** What the bridge forwarded, by call, with what main answered. */
  let asked: Array<{ path: string; args: unknown[]; answer: unknown }>;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    env.userData = temp('userdata');
    const dir = temp('project');
    await (await ProjectSession.create(dir, createStarterState('blank', 'Riverside Bakery', false))).close();
    c = new Controller(() => null);
    c.send = () => undefined;
    c.startRuntime = async () => undefined;
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());

    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(15_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // The bridge's calls, answered by the controller as main answers them over IPC.
    const calls: Record<string, (a: never) => unknown> = {
      'project.reviewContentImport': (a: Parameters<typeof c.reviewContentImport>) => c.reviewContentImport(...a),
      'project.unlockBackup': (a: Parameters<typeof c.unlockBackup>) => c.unlockBackup(...a),
      'project.forgetBackupPassword': (a: Parameters<typeof c.forgetBackupPassword>) => c.forgetBackupPassword(...a),
      'project.chooseImportSite': async (a: Parameters<typeof c.chooseImportSite>) => {
        readId = a[3];
        const r = await c.chooseImportSite(...a);
        await held;
        return r;
      },
      'project.commitPostImport': (a: Parameters<typeof c.commitPostImport>) => c.commitPostImport(...a),
      'project.cancelPostImport': (a: Parameters<typeof c.cancelPostImport>) => c.cancelPostImport(...a),
      'project.refreshPostImport': (a: Parameters<typeof c.refreshPostImport>) => c.refreshPostImport(...a),
      'project.snapshot': () => c.snapshot()
    };
    asked = [];
    await page.exposeFunction('main', async (path: string, args: string) => {
      const r = await calls[path](JSON.parse(args) as never);
      asked.push({ path, args: JSON.parse(args) as unknown[], answer: r });
      return r === undefined ? undefined : JSON.stringify(r);
    });
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    held = undefined;
    readId = undefined;
    await context?.close();
    await c?.close();
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
    expect(errors).toEqual([]);
  });

  /** Open Import from Posts over the project as it is, and drop file `name` (`bytes`) on it, from this computer. */
  const drop = async (name: string, bytes: Buffer) => {
    const file = join(temp('drops'), name);
    writeFileSync(file, bytes);
    await page.evaluate(
      ([name, file]) => {
        const w = globalThis as unknown as { dropped?: Record<string, string> };
        w.dropped = { ...w.dropped, [name]: file };
      },
      [name, file] as const
    );
    await page.evaluate(
      (snapshot) => (globalThis as unknown as { mount(s: unknown): void }).mount(snapshot),
      JSON.parse(JSON.stringify(c.snapshot())) as unknown
    );
    await page.getByRole('dialog', { name: 'Import', exact: true }).waitFor();
    await page.evaluate((name) => (globalThis as unknown as { so: { drop(n: string): void } }).so.drop(name), name);
  };

  it('reviews a dropped backup as the WordPress site it holds, and imports its posts, pages and pictures', async () => {
    const backup = wpress(siteFiles({ '2019/03/loaf.jpg': await jpeg(120), '2019/03/snow.jpg': await jpeg(40) }));
    await drop('riverside-20240101-120000-abc123.wpress', backup);
    // The review takes the dialog's place, with the backup's posts and pages.
    await page.getByTestId('post-import-confirm').waitFor();
    expect(await page.getByTestId('post-import-row').allTextContents()).toEqual([
      expect.stringContaining('Winter workshop'),
      expect.stringContaining('Spring menu')
    ]);
    expect(await page.getByTestId('post-import-page-row').allTextContents()).toEqual([
      expect.stringContaining('About us'),
      expect.stringContaining('Team')
    ]);
    await page.getByTestId('post-import-confirm').click();
    await page.getByTestId('post-import-result-lead').waitFor();
    expect(await page.getByTestId('post-import-result-lead').textContent()).toMatch(/^The import is done\./);

    const state = c.snapshot()!.state;
    const entries = Object.values(state.collections.posts.entries);
    expect(entries.map((e) => e.title).sort()).toEqual(['Spring menu', 'Winter workshop']);
    const assets = Object.values(state.assets.assets);
    expect(assets.map((a) => a.originalName).sort()).toEqual(['loaf.jpg', 'snow.jpg']);
    expect(entries.find((e) => e.title === 'Winter workshop')!.featuredImage).toBe(assets.find((a) => a.originalName === 'snow.jpg')!.id);
    expect(Object.values(state.pages).map((p) => p.route)).toEqual(expect.arrayContaining(['/about/', '/about/team/']));
  });

  it('says in the dialog why a backup it doesn’t cover can’t be imported, and stays for another', async () => {
    await drop('odd.wpress', wpress(siteFiles({}, {}, { Compression: { Enabled: true, Type: 'zstd' } })));
    const dialog = page.getByRole('dialog', { name: 'Import', exact: true });
    await expect.poll(() => dialog.textContent()).toContain('odd.wpress is compressed in a way Import can’t open.');
    expect(await page.evaluate(() => (globalThis as unknown as { so: { modal(): string | null } }).so.modal())).toBe('import');
    expect(c.snapshot()!.state.collections.posts).toBeUndefined();
  });

  it('offers a network backup’s sites by name and address, and reviews and imports the one chosen alone (#3710)', async () => {
    await drop(
      'network.wpress',
      wpress(
        networkFiles({ '2019/03/loaf.jpg': await jpeg(120), '2019/03/snow.jpg': await jpeg(40) }, { '2019/03/loaf.jpg': await jpeg(200) })
      )
    );
    const dialog = page.getByRole('dialog', { name: 'Choose a site', exact: true });
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain('“network.wpress” is a backup of a WordPress network of 2 sites.');
    // Each site by its name, with its address and whether it is the main site; the main site chosen until another is.
    const main = dialog.getByRole('radio', { name: 'Riverside Bakery', exact: true });
    const kitchen = dialog.getByRole('radio', { name: 'Kitchen Notes', exact: true });
    expect(await main.isChecked()).toBe(true);
    /** What a radio's description says, each part in order. */
    const notes = async (radio: Locator) =>
      Promise.all(
        ((await radio.getAttribute('aria-describedby')) ?? '').split(' ').map((id) => page.locator(`[id="${id}"]`).textContent())
      );
    expect(await notes(main)).toEqual(['Main site', 'https://network.example']);
    expect(await notes(kitchen)).toEqual(['https://network.example/kitchen']);
    await kitchen.check();
    await page.getByTestId('import-site-read').click();
    // The chosen site's review takes the dialog's place, with that site's posts and pages alone.
    await page.getByTestId('post-import-confirm').waitFor();
    expect(await page.getByTestId('post-import-row').allTextContents()).toEqual([
      expect.stringContaining('Soup of the day'),
      expect.stringContaining('Spring menu')
    ]);
    await page.getByTestId('post-import-confirm').click();
    await page.getByTestId('post-import-result-lead').waitFor();

    const state = c.snapshot()!.state;
    expect(
      Object.values(state.collections.posts.entries)
        .map((e) => e.title)
        .sort()
    ).toEqual(['Soup of the day', 'Spring menu']);
    // Its own picture; the main site's picture of snow is not this site's.
    expect(Object.values(state.assets.assets).map((a) => a.originalName)).toEqual(['loaf.jpg']);
  });

  it('closes the choice of a site whose review came while the project was being left, and keeps nothing of it', async () => {
    await drop('network.wpress', wpress(networkFiles({}, {})));
    const dialog = page.getByRole('dialog', { name: 'Choose a site', exact: true });
    await dialog.waitFor();
    let release!: () => void;
    held = new Promise<void>((resolve) => (release = resolve));
    await page.getByTestId('import-site-read').click();
    // Read, its choice used up for its review, while a Quit asks about changes not saved.
    await vi.waitFor(() => expect(partOf<{ siteChoice: unknown }>(c, 'posts').siteChoice).toBeNull());
    await page.evaluate(() => (globalThis as unknown as { so: { leave(on: boolean): void } }).so.leave(true));
    release();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { so: { modal(): string | null } }).so.modal())).toBeNull();
    // The author stays: nothing is left on screen waiting on a choice that has gone, and the review was let go of.
    await page.evaluate(() => (globalThis as unknown as { so: { leave(on: boolean): void } }).so.leave(false));
    await expect.poll(() => partOf<{ postImport: unknown }>(c, 'posts').postImport).toBeNull();
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('closes the choice of a site whose review came as its read was canceled, and keeps nothing of it', async () => {
    await drop('network.wpress', wpress(networkFiles({}, {})));
    const dialog = page.getByRole('dialog', { name: 'Choose a site', exact: true });
    await dialog.waitFor();
    let release!: () => void;
    held = new Promise<void>((resolve) => (release = resolve));
    await page.getByTestId('import-site-read').click();
    // Its review made, the choice used up, as the status bar's Cancel is clicked.
    await vi.waitFor(() => expect(partOf<{ siteChoice: unknown }>(c, 'posts').siteChoice).toBeNull());
    await page.evaluate(
      ([opening, id]) => {
        const so = (globalThis as unknown as { so: { reading(o: string, r: string): void; cancelRead(): void } }).so;
        so.reading(opening, id);
        so.cancelRead();
      },
      [c.snapshot()!.workspaceKey, readId!] as const
    );
    release();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { so: { modal(): string | null } }).so.modal())).toBeNull();
    await expect.poll(() => partOf<{ postImport: unknown }>(c, 'posts').postImport).toBeNull();
  });

  it('lets go of a network backup when the choice of its site is canceled', async () => {
    await drop('network.wpress', wpress(networkFiles({}, {})));
    const dialog = page.getByRole('dialog', { name: 'Choose a site', exact: true });
    await dialog.waitFor();
    const choice = await page.evaluate(() => (globalThis as unknown as { so: { choice(): string | null } }).so.choice());
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { so: { modal(): string | null } }).so.modal())).toBeNull();
    // The choice is let go of in the main process, not only closed on screen.
    await expect.poll(() => partOf<{ siteChoice: unknown }>(c, 'posts').siteChoice).toBeNull();
    expect(await c.chooseImportSite(c.snapshot()!.workspaceKey, choice!, '2')).toEqual({
      ok: false,
      message: 'This import was already finished or canceled. Choose Import… again.'
    });
    expect(c.snapshot()!.state.collections.posts).toBeUndefined();
  });

  describe('protected by a password (#3709)', () => {
    const PASSWORD = 'PW-sentinel-Rye✓';
    const WRONG = 'WRONG-sentinel-pw';
    const locked = async () =>
      wpress(siteFiles({ '2019/03/loaf.jpg': await jpeg(120), '2019/03/snow.jpg': await jpeg(40) }, {}, encryptedPackage(PASSWORD)), {
        password: PASSWORD
      });
    const field = () => page.getByLabel('Backup password', { exact: true });
    const editorHolds = () => page.evaluate(() => (globalThis as unknown as { so: { held(): string } }).so.held());

    it('asks for its password in the dialog, says a wrong one is wrong and asks again, then reviews and imports it', async () => {
      await drop('locked.wpress', await locked());
      const prompt = page.getByTestId('import-password');
      await prompt.waitFor();
      expect(await prompt.textContent()).toContain('“locked.wpress” is protected by a password.');
      // A password field, with focus, and nothing to open until something is typed.
      expect(await field().getAttribute('type')).toBe('password');
      await expect
        .poll(() =>
          field().evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement)
        )
        .toBe(true);
      expect(await page.getByRole('button', { name: 'Read backup', exact: true }).isDisabled()).toBe(true);
      // A wrong one: said, the field emptied, and asked again with focus back in it.
      await field().fill(WRONG);
      await page.getByRole('button', { name: 'Read backup', exact: true }).click();
      await page.getByTestId('import-password-wrong').waitFor();
      expect(await page.getByRole('alert').first().textContent()).toBe('That isn’t the backup’s password. Check it, then try again.');
      expect(await field().inputValue()).toBe('');
      expect(await field().getAttribute('aria-invalid')).toBe('true');
      await expect
        .poll(() =>
          field().evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement)
        )
        .toBe(true);
      // The right one, sent with Return: the review takes the dialog's place, and nothing else is chosen.
      await field().fill(PASSWORD);
      await field().press('Enter');
      await page.getByTestId('post-import-confirm').waitFor();
      expect(await page.getByTestId('post-import-row').allTextContents()).toEqual([
        expect.stringContaining('Winter workshop'),
        expect.stringContaining('Spring menu')
      ]);
      expect(await editorHolds()).not.toContain(PASSWORD);
      await page.getByTestId('post-import-confirm').click();
      await page.getByTestId('post-import-result-lead').waitFor();
      const assets = Object.values(c.snapshot()!.state.assets.assets);
      expect(assets.map((a) => a.originalName).sort()).toEqual(['loaf.jpg', 'snow.jpg']);
      // Each password went to main once, with its try, and came back in nothing: nor does the editor hold either.
      expect(asked.filter((x) => x.path === 'project.unlockBackup').map((x) => x.args[2])).toEqual([WRONG, PASSWORD]);
      const answers = JSON.stringify(asked.map((x) => x.answer));
      const page_ = (await page.content()) + (await editorHolds());
      for (const secret of [PASSWORD, WRONG]) {
        expect(answers).not.toContain(secret);
        expect(page_).not.toContain(secret);
      }
    });

    it('lets the backup go when the author cancels, back to choosing a file, or closes Import', async () => {
      await drop('locked.wpress', await locked());
      await page.getByTestId('import-password').waitFor();
      const first = asked.find((x) => x.path === 'project.reviewContentImport')!.answer as { password: { id: string } };
      await field().fill(PASSWORD);
      await page.getByRole('button', { name: 'Choose another file', exact: true }).click();
      // Back to choosing a file, with focus there, the backup let go of: it can't be unlocked after.
      await page.getByTestId('import-drop').waitFor();
      await expect
        .poll(() =>
          page
            .getByRole('button', { name: 'Choose a file…' })
            .evaluate((el) => el === (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement)
        )
        .toBe(true);
      expect(await page.getByTestId('import-password').count()).toBe(0);
      await vi.waitFor(() =>
        expect(asked.filter((x) => x.path === 'project.forgetBackupPassword').map((x) => x.args[0])).toEqual([first.password.id])
      );
      expect(await c.unlockBackup(c.snapshot()!.workspaceKey, first.password.id, PASSWORD)).toMatchObject({
        ok: false,
        message: expect.stringContaining('no longer open')
      });
      // Asked again, then Import closed with Escape: let go of too.
      await page.evaluate((name) => (globalThis as unknown as { so: { drop(n: string): void } }).so.drop(name), 'locked.wpress');
      await page.getByTestId('import-password').waitFor();
      const second = asked.filter((x) => x.path === 'project.reviewContentImport').at(-1)!.answer as { password: { id: string } };
      expect(second.password.id).not.toBe(first.password.id);
      await field().press('Escape');
      await expect.poll(() => page.evaluate(() => (globalThis as unknown as { so: { modal(): string | null } }).so.modal())).toBeNull();
      await vi.waitFor(() =>
        expect(asked.filter((x) => x.path === 'project.forgetBackupPassword').map((x) => x.args[0])).toEqual([
          first.password.id,
          second.password.id
        ])
      );
      expect(c.snapshot()!.state.collections.posts).toBeUndefined();
    });
  });
});
