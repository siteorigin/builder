/**
 * The editor's project worker (#4277) in a real browser, built and served as the editor is: from the editor's own
 * origin, under its content security policy (no blob: workers, no eval), both as the build makes it (the renderer's
 * worker options, served through the built editor's own response headers, main/editor-security.ts) and as Vite's
 * development server serves it. No worker runs before a question is asked of an open project; the first starts one,
 * which follows the project's changes and answers from its copy; closing the project ends it, every time.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type Worker } from 'playwright';
import { build, createServer, type Rolldown, type ViteDevServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState } from '@shared/types';
import type * as OneByte from '../../build/one-byte.cjs';
import { withEditorHeaders } from '../../src/main/editor-security';
import { editorCsp, editorCspPlugin, withEditorCsp } from '../../src/shared/editor-csp';
import { editorWorkerBuild } from '../../src/shared/editor-workers';
import appConfig from '../../electron.vite.config';
// What the page runs, imported here too, so a change to any of it runs this test (vitest --changed follows imports).
import '../../src/renderer/src/lib/project-worker/bridge';
import '../../src/renderer/src/lib/project-worker/mirror';
import '../../src/renderer/src/lib/project-worker/queries/project-info.worker-query';
import '../../src/renderer/src/lib/project-worker/queries/token-usage.worker-query';
import { tokenUsage } from '../../src/renderer/src/lib/project-worker/queries/token-uses';
import type { TokenUsePlaces } from '@engine/tokens';
import { applyOperations } from '@pipeline/apply';
import '../../src/renderer/src/lib/project-worker/queries/find-content.worker-query';
import '../../src/renderer/src/lib/project-worker/queries/plan-replace.worker-query';
import { findContent, planReplace } from '@shared/find-content';
import '../../src/renderer/src/lib/project-worker/queries/seo-report.worker-query';
import { seoReportOf } from '../../src/renderer/src/lib/seo-report';

const { oneByteScriptsPlugin } = createRequire(import.meta.url)('../../build/one-byte.cjs') as typeof OneByte;
/** The editor's worker build options, as electron.vite.config.ts gives them to the renderer's build. */
const APP_WORKER = (appConfig as unknown as { renderer: { worker: ReturnType<typeof editorWorkerBuild<{ name: string }>> } }).renderer
  .worker;
const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://project-worker.test';
const ALIAS = Object.fromEntries(
  ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
);
const path = (p: string) => JSON.stringify(resolve(p));
const lib = (p: string) => path(`src/renderer/src/lib/project-worker/${p}`);

/**
 * The page's side, after `setProject`, `ask` and `running` are defined: a project's snapshots made by the real feed and
 * reader, as the editor's transport makes them, put where the bridge reads them.
 */
const HARNESS = [
  `import { ProjectFeed, ProjectFeedReader } from ${path('src/shared/project-feed')};`,
  `import { projectInfo } from ${lib('queries/project-info')};`,
  `import { tokenUsageQuery } from ${lib('queries/token-uses')};`,
  `import { findSiteContent } from ${lib('queries/find-content')};`,
  `import { reviewReplace } from ${lib('queries/plan-replace')};`,
  `import { seoReport } from ${lib('queries/seo-report')};`,
  'let feed = new ProjectFeed();',
  'let reader = new ProjectFeedReader();',
  'let revision = 0;',
  'let state = window.__project;',
  "let key = '';",
  'const snapshotOf = () => ({ dir: "/p", state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], runtime: { state: "ready" }, recoveryNotes: [], aiBusy: false, aiRunId: null, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, workspaceKey: key, recentExports: [] });',
  'const show = () => setProject(reader.read(structuredClone(feed.next(snapshotOf()))));',
  'window.__test = {',
  '  open(k) { key = k; feed = new ProjectFeed(); reader = new ProjectFeedReader(); revision++; show(); },',
  '  rename(name) { state = { ...state, site: { ...state.site, name } }; revision++; show(); },',
  '  close() { setProject(null); },',
  '  info: () => ask(projectInfo).then((value) => ({ value }), (e) => ({ error: e.name, reason: e.reason ?? null, message: e.message })),',
  '  tokens: () => ask(tokenUsageQuery).then(({ places, ...usage }) => ({ ...usage, places: [...places].map(([id, u]) => [id, Object.fromEntries(Object.entries(u).map(([k, m]) => [k, [...m]]))]) })),',
  '  running: () => running(),',
  // Find and replace's search and review (#4299), worked out by the worker as the editor asks them.
  '  async find(query) {',
  '    const found = await ask(findSiteContent, { query, matchCase: false, wholeWord: false, sample: null, role: null, grant: null });',
  '    const chosen = found.matches.filter((m) => !m.blocked);',
  "    const review = await ask(reviewReplace, { chosen, replacement: 'Brookside', sample: null, role: null, grant: null });",
  '    return { found: found.matches.length, chosen: chosen.length, operations: review.plan.operations.length, error: review.plan.error ?? null };',
  '  },',
  '  seo: (day) => ask(seoReport, { day }).then((value) => ({ value }), (e) => ({ error: e.name, reason: e.reason ?? null, message: e.message })),',
  '};'
];

/** The built page: the editor's real store, catalogue and project worker. */
const BUILT_ENTRY = [
  `import { registerPacks } from ${path('src/catalogue/index')};`,
  `import { useStore } from ${path('src/renderer/src/store')};`,
  `import { projectWorker } from ${lib('index')};`,
  'registerPacks(window.__packs);',
  "const setProject = (snap) => useStore.setState(snap ? { screen: 'editor', snapshot: snap } : { screen: 'welcome', snapshot: null });",
  'const ask = (q, input) => projectWorker.ask(q, input);',
  'const running = () => projectWorker.running;',
  ...HARNESS
].join('\n');

/** The development server's page: the bridge and the worker, with a store of its own (the editor's is not needed here). */
const DEV_ENTRY = [
  `import { listThemes, packsGeneration, registerPacks } from ${path('src/catalogue/index')};`,
  `import { createProjectWorkerBridge } from ${lib('bridge')};`,
  `import { spawnProjectWorker } from ${lib('spawn')};`,
  'registerPacks(window.__packs);',
  'let project = null;',
  'const listeners = new Set();',
  'const bridge = createProjectWorkerBridge({ project: () => project, subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)), packs: () => ({ generation: packsGeneration(), list: listThemes }), spawn: spawnProjectWorker });',
  'const setProject = (snap) => { project = snap; for (const fn of [...listeners]) fn(); };',
  'const ask = (q, input) => bridge.ask(q, input);',
  'const running = () => bridge.running;',
  ...HARNESS
].join('\n');

/** The preload bridge the editor's store reaches for: every call answers nothing. */
const BRIDGE = () => {
  const any = (): unknown =>
    new Proxy(function () {}, { get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()), apply: () => any() });
  (globalThis as unknown as { builder: unknown }).builder = new Proxy(
    {},
    { get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any()) }
  );
};

const page = (script: string) =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="${script}"></script></body></html>`;

const entryPlugin = (id: string, code: string) => ({
  name: 'project-worker-test-entry',
  enforce: 'pre' as const,
  resolveId: (source: string) => (source === id ? `\0${id}` : null),
  load: (source: string) => (source === `\0${id}` ? code : null)
});

/**
 * The page built as the editor is: relative to where it is served (electron-vite's base), its worker with the renderer
 * build's own worker options.
 */
async function bundle(): Promise<Map<string, string | Uint8Array>> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    root: resolve('src/renderer'),
    base: './',
    resolve: { alias: ALIAS },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [entryPlugin('project-worker-entry', BUILT_ENTRY), oneByteScriptsPlugin('renderer')],
    worker: APP_WORKER,
    build: {
      write: false,
      minify: 'oxc',
      rolldownOptions: {
        input: { entry: 'project-worker-entry' },
        output: {
          format: 'es',
          charset: 'ascii',
          keepNames: true,
          entryFileNames: 'assets/[name].js',
          chunkFileNames: 'assets/[name]-[hash].js'
        }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = new Map<string, string | Uint8Array>();
  for (const o of (Array.isArray(out) ? out[0] : out).output) files.set(o.fileName, o.type === 'chunk' ? o.code : o.source);
  return files;
}

const typeOf = (file: string) =>
  file.endsWith('.js')
    ? 'text/javascript; charset=utf-8'
    : file.endsWith('.html')
      ? 'text/html; charset=utf-8'
      : 'application/octet-stream';

/** Site styles' token usage of `state`, as the page hands it back: its maps as lists of entries. */
const tokensOf = (state: ProjectState) => {
  const { places, ...usage } = tokenUsage(state);
  return {
    ...usage,
    places: [...places].map(([id, u]: [string, TokenUsePlaces]) => [
      id,
      Object.fromEntries(Object.entries(u).map(([k, m]: [string, Map<string, string>]) => [k, [...m]]))
    ])
  };
};

/** The starter with a style of the project's own, set on its home page and written into its custom CSS. */
function withTeal(): ProjectState {
  const s = structuredClone(
    applyOperations(createStarterState('business', 'Riverside Studio', false), [
      { type: 'token.create', group: 'color', label: 'Teal', value: '#008080' }
    ]).state
  );
  const home = s.pages[s.site.homePageId];
  const node = home.nodes[home.rootIds[0]];
  node.styles = { ...node.styles, base: { ...node.styles?.base, color: { token: 'color.custom-teal' } as never } };
  s.site.globalCss = '.x { color: var(--so-color-custom-teal); }';
  return s;
}

interface Info {
  value?: { name: string; pages: number; entries: number; theme: { id: string; loaded: string | null } };
  error?: string;
  reason?: string | null;
  message?: string;
}

describe.skipIf(!browserInstalled)('the project worker in a browser (#4277)', { timeout: 120_000 }, () => {
  const project = withTeal();
  const packs = listThemes();
  const loaded = packs.find((p) => p.id === project.themeLock.theme.id)?.version ?? null;
  const entries = Object.values(project.collections ?? {}).reduce((n, c) => n + Object.keys(c.entries).length, 0);
  let browser: Browser;
  let files: Map<string, string | Uint8Array>;
  let context: BrowserContext | null = null;
  let errors: string[] = [];

  beforeAll(async () => {
    [files, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await context?.close();
    context = null;
    // The editor's own errors only: the worker refused another origin on purpose.
    expect(errors.filter((e) => !/elsewhere\.test/.test(e))).toEqual([]);
    errors = [];
  });

  const load = async (url: string, serve?: (ctx: BrowserContext) => Promise<unknown>): Promise<Page> => {
    context = await browser.newContext();
    await context.route('http://elsewhere.test/**', (route) =>
      route.fulfill({ headers: { 'access-control-allow-origin': '*' }, body: 'reached' })
    );
    await serve?.(context);
    await context.addInitScript(BRIDGE);
    await context.addInitScript(({ project, packs }) => Object.assign(globalThis, { __project: project, __packs: packs }), {
      project,
      packs
    });
    const p = await context.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('console', (m) => void (m.type() === 'error' && errors.push(m.text())));
    await p.goto(url);
    await p.waitForFunction(() => 'running' in ((globalThis as unknown as { __test?: object }).__test ?? {}));
    return p;
  };
  const call = <T>(p: Page, name: string, arg?: string) =>
    p.evaluate(
      ([n, a]) => (globalThis as unknown as { __test: Record<string, (a?: string) => unknown> }).__test[n!](a ?? undefined),
      [name, arg]
    ) as Promise<T>;
  const closed = (w: Worker) => new Promise<void>((done) => w.once('close', () => done()));
  /** What the worker's own script came with: its type, and the policy it runs under. */
  const headersOf = (p: Page, url: string) =>
    p.evaluate((u) => fetch(u).then((r) => ({ type: r.headers.get('content-type'), csp: r.headers.get('content-security-policy') })), url);
  /**
   * Whether the worker itself may reach another origin: never, under the editor's policy (connect-src 'self'), which
   * only the worker's own script can have brought it. The other origin answers anyone who reaches it.
   */
  const reachesElsewhere = (w: Worker) =>
    w.evaluate(() =>
      fetch('http://elsewhere.test/x').then(
        (r) => r.text(),
        (e: Error) => e.name
      )
    );

  /** The questions and lifecycle both servings must get right. */
  async function exercise(p: Page, workerUrl: RegExp, policy: string) {
    // Welcome, then a project open that nobody has asked about: no worker.
    expect(p.workers()).toEqual([]);
    await call(p, 'open', 'w1');
    expect(await call(p, 'running')).toBe(false);
    expect(p.workers()).toEqual([]);

    // The first question starts it, from the editor's origin, and it answers from its copy with the themes it was sent.
    const started = p.waitForEvent('worker');
    const first = await call<Info>(p, 'info');
    expect(first).toEqual({
      value: {
        name: 'Riverside Studio',
        pages: Object.keys(project.pages).length,
        components: Object.keys(project.components).length,
        entries,
        theme: { id: project.themeLock.theme.id, loaded }
      }
    });
    const worker = await started;
    expect(p.workers()).toEqual([worker]);
    // Site styles' token usage (#4301), worked out there as the editor would work it out itself.
    const tokens = tokensOf(project);
    expect(tokens.counts['color.custom-teal']).toBe(1);
    expect(tokens.written['color.custom-teal']).toEqual(["the site's custom CSS"]);
    expect(tokens.places).toContainEqual([
      'color.custom-teal',
      expect.objectContaining({ pages: [[project.site.homePageId, expect.any(String)]] })
    ]);
    expect(await call(p, 'tokens')).toEqual(tokens);
    expect(worker.url()).toMatch(workerUrl);
    expect(await headersOf(p, worker.url())).toEqual({ type: expect.stringMatching(/^text\/javascript/), csp: policy });
    expect(await reachesElsewhere(worker)).toBe('TypeError');

    // It follows the project's changes.
    await call(p, 'rename', 'Riverside Workshop');
    expect((await call<Info>(p, 'info')).value?.name).toBe('Riverside Workshop');

    // Find and replace's search and its review of a replacement are answered there too, under the same policy (#4299).
    const renamed = { ...project, site: { ...project.site, name: 'Riverside Workshop' } };
    const matches = findContent(renamed, 'Riverside');
    const chosen = matches.filter((m) => !m.blocked);
    expect(chosen.length).toBeGreaterThan(0);
    expect(await call(p, 'find', 'Riverside')).toEqual({
      found: matches.length,
      chosen: chosen.length,
      operations: planReplace(renamed, chosen, 'Brookside').operations.length,
      error: null
    });
    expect(p.workers()).toEqual([worker]);

    // Closing the project ends it, and a question then starts nothing.
    const ended = closed(worker);
    await call(p, 'close');
    await ended;
    expect(p.workers()).toEqual([]);
    expect(await call(p, 'running')).toBe(false);
    expect(await call<Info>(p, 'info')).toMatchObject({ error: 'ProjectQueryError', reason: 'closed' });

    // Opened, asked and closed again and again: a worker for each opening asked about, none left after.
    for (const k of ['w2', 'w3']) {
      await call(p, 'open', k);
      const next = p.waitForEvent('worker');
      expect((await call<Info>(p, 'info')).value?.name).toBe('Riverside Workshop');
      const w = await next;
      const gone = closed(w);
      await call(p, 'close');
      await gone;
      expect(p.workers()).toEqual([]);
    }
  }

  it('is built as the editor builds it: its own module script in the workers folder, one byte a character', () => {
    // The renderer build's worker options: the workers' folder for every script of a worker, checked to one byte a
    // character and its packages among the editor's notices.
    expect(APP_WORKER.rolldownOptions.output).toMatchObject({
      charset: 'ascii',
      entryFileNames: expect.stringMatching(/^assets\/workers\//),
      chunkFileNames: expect.stringMatching(/^assets\/workers\//)
    });
    expect(APP_WORKER.plugins().map((p) => p.name)).toEqual(['siteorigin-bundled-packages-worker', 'siteorigin-one-byte-scripts']);
    const workers = [...files.keys()].filter((f) => f.startsWith('assets/workers/'));
    expect(workers).toEqual([expect.stringMatching(/^assets\/workers\/project-state\.worker-[\w-]+\.js$/)]);
    const script = String(files.get(workers[0]));
    expect([...Buffer.from(script)].every((b) => b < 0x80)).toBe(true);
    // A module worker that carries its questions and the catalogue, and nothing of the editor's interface.
    expect(script).toMatch(/project-info/);
    // "Reactions" (Giscus's setting, and "Reacties" in Dutch) are words of the site's comments, not the library.
    expect(script).not.toMatch(/react(?!ions?|ies)/i);
    // Reached from the page relative to it, never as a blob: or data: address.
    const entry = String(files.get('assets/entry.js'));
    expect(entry).toContain('workers/project-state.worker-');
    expect(entry).not.toMatch(/blob:|data:text\/javascript/);
  });

  /**
   * The built page from SITE, as app://editor serves it, or with no policy sent with its worker's script (the page's
   * header and meta as ever) when `workerHeader` is false.
   */
  const served: string[] = [];
  const serveBuilt = (workerHeader: boolean) => (ctx: BrowserContext) =>
    ctx.route(`${SITE}/**`, async (route) => {
      const at = new URL(route.request().url()).pathname;
      const file = at === '/' ? 'index.html' : at.slice(1);
      const body = file === 'index.html' ? withEditorCsp(page('./assets/entry.js'), false) : files.get(file);
      if (body === undefined) return route.fulfill({ status: 404, body: '' });
      served.push(file);
      const fetched = new Response(body as string | Uint8Array, { headers: { 'content-type': typeOf(file) } });
      // As app://editor serves it: the editor's policy as a header on its page and its workers' scripts.
      const res = withEditorHeaders(fetched, `/app/out/renderer/${file}`);
      const headers = Object.fromEntries(res.headers);
      if (!workerHeader && file.startsWith('assets/workers/')) delete headers['content-security-policy'];
      return route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
    });

  it('runs built, from the editor’s origin, under the built editor’s policy', async () => {
    served.length = 0;
    const p = await load(`${SITE}/`, serveBuilt(true));
    // The page itself is under the built editor's policy, header and meta alike, and nothing of the worker is fetched yet.
    expect(await headersOf(p, `${SITE}/`)).toEqual({ type: expect.stringMatching(/^text\/html/), csp: editorCsp(false) });
    expect(served.some((f) => f.startsWith('assets/workers/'))).toBe(false);
    await exercise(p, /^http:\/\/project-worker\.test\/assets\/workers\/project-state\.worker-[\w-]+\.js$/, editorCsp(false));
  });

  it('works out the site’s SEO report as the editor’s own functions do (#4300)', async () => {
    const p = await load(`${SITE}/`, serveBuilt(true));
    await call(p, 'open', 'w1');
    const day = '2026-12-08';
    expect(await call(p, 'seo', day)).toEqual({ value: seoReportOf(project, day) });
    // And again for the project as it changes.
    await call(p, 'rename', 'Riverside Workshop');
    const renamed = { ...project, site: { ...project.site, name: 'Riverside Workshop' } };
    expect(await call(p, 'seo', day)).toEqual({ value: seoReportOf(renamed, day) });
  });

  it('is held to the policy by its own script’s header, not its page’s', async () => {
    // Served without it, the same worker under the same page reaches what the policy forbids.
    const p = await load(`${SITE}/`, serveBuilt(false));
    await call(p, 'open', 'w1');
    const started = p.waitForEvent('worker');
    expect((await call<Info>(p, 'info')).value?.name).toBe('Riverside Studio');
    expect(await reachesElsewhere(await started)).toBe('reached');
  });

  describe('served by the development server', () => {
    let server: ViteDevServer;
    let origin: string;
    beforeAll(async () => {
      server = await createServer({
        configFile: false,
        logLevel: 'silent',
        root: resolve('src/renderer'),
        resolve: { alias: ALIAS },
        appType: 'custom',
        optimizeDeps: { noDiscovery: true, include: [] },
        server: { host: '127.0.0.1', port: 0, hmr: false, ws: false },
        worker: editorWorkerBuild(() => []),
        plugins: [
          editorCspPlugin(),
          entryPlugin('virtual:project-worker-dev', DEV_ENTRY),
          {
            name: 'project-worker-test-page',
            configureServer(s: ViteDevServer) {
              s.middlewares.use((req, res, next) => {
                if (req.url !== '/') return next();
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.end(withEditorCsp(page('/@id/virtual:project-worker-dev'), true));
              });
            }
          }
        ]
      });
      await server.listen();
      origin = `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}`;
    }, 60_000);
    afterAll(async () => {
      await server?.close();
    });

    it('runs from the development server’s origin, under its policy', async () => {
      const p = await load(`${origin}/`);
      const escaped = origin.replace(/[.:/]/g, '\\$&');
      await exercise(
        p,
        new RegExp(`^${escaped}/src/lib/project-worker/project-state\\.worker\\.ts\\?worker_file&type=module$`),
        editorCsp(true)
      );
    });
  });
});
