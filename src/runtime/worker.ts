/**
 * Project runtime worker (Electron utility process).
 * Runs the project's own Vite/SvelteKit toolchain: dev server for preview and production builds.
 * Its environment is constructed explicitly by the main process and never contains provider credentials.
 */
import { createRequire, registerHooks } from 'node:module';
import { readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from 'vite';
import { maskSecrets, serializeBuildError } from './build-diagnostics';
import { bundlePackages } from './bundle-packages';
import { createTimer, formatMs, formatParts } from './create-timing';
import { routeDebugOutput } from './debug-output';
import { devPlugin } from './dev-plugin';
import { previewCompiler } from './preview-compile';
import { firstPagePlugin } from './first-page';
import { guardProjectFolder } from './folder-guard';
import { viteNativeBinaries } from './native-binaries';
import {
  canonicalDir,
  crossDrivePlugin,
  externalTools,
  frameAncestorsCsp,
  framePolicyPlugin,
  liveGuestPlugin,
  previewFsPolicy,
  unwatched
} from './policy';
import { collectGarbage, createIdleCollector, heapGrowth, IDLE_COLLECT, idleCollectPlugin, type IdleCollector } from './idle-collect';
import { createPublicationGate, type GateServer, type PublicationGate } from './publication-gate';
import {
  homeClientModules,
  invalidatePreviewRoutes,
  PREVIEW_CLIENT_DIRECTORY,
  previewClientAlias,
  previewToolAlias,
  waitForPreviewPage,
  warmRouteModules,
  type WarmServer
} from './preview-ready';
import { PREVIEW_FIRST_PAGE, type PreviewStartStep } from '@shared/preview-start';
import { serveBuilt } from './serve-built';
import { allowLinksWithoutPrivilege } from './windows-links';
import { SHOP_CONNECTION_PATH, isShopView, type ShopView } from '@shared/shop-view';
import { keepLinkTargetsOnRemove } from './windows-remove';
import type { ToolsRun } from '../main/runtime/project-tools';

type Msg =
  /** `tools`: the website tools the editor named for the project (project-tools.ts). */
  | {
      type: 'start';
      publicationTempPrefix: string;
      compileCache?: string;
      dir: string;
      tools: ToolsRun;
      port?: number;
      packaged?: boolean;
      perf?: boolean;
      /** Which shop the pages show (shared/shop-view.ts), as the editor last chose for this project. */
      shopView?: ShopView;
    }
  /** `ticket`: the editor's number for this notification, given back with the revision's publication. */
  | { type: 'revision'; revision: number; ticket?: number }
  | { type: 'hold'; id: string }
  /** Compile the modules of the page at `route` ahead of it being opened (warmRoute). */
  | { type: 'warmRoute'; route: string }
  /** Show the shop as `view` (shared/shop-view.ts); the editor then sends a revision to learn when the pages have it. */
  | { type: 'shopView'; view: ShopView }
  | { type: 'release'; id: string; files: string[] }
  /** `bundlePackages`: a Node.js server's own packages go in its server code (bundle-packages.ts). */
  | { type: 'build'; dir: string; tools: ToolsRun; bundlePackages?: boolean }
  /** Serve a website built as a Node.js server (its adapter-node folder) on loopback, for the export's checks. */
  | { type: 'serve-built'; dir: string }
  | { type: 'stop' };

// Before Vite or anything of the project's runs: a folder either removes must not take what a junction in it leads to.
keepLinkTargetsOnRemove();

const port = (
  process as unknown as { parentPort: { on: (e: string, cb: (ev: { data: Msg }) => void) => void; postMessage: (m: unknown) => void } }
).parentPort;
const post = (m: unknown) => port.postMessage(m);
/** Say which step of the start begins now (#3264): the editor shows it, and takes a step ending as the start's progress. */
const step = (name: PreviewStartStep) => post({ type: 'step', step: name });

type Ws = { send: (p: unknown) => void; on: (event: string, fn: (data: unknown, client: object) => void) => void };
let server: { close: () => Promise<void>; ws: Ws; httpServer: unknown } | null = null;
/** The project folder `server` serves, as Vite names it, for warmRoute. */
let serverDir: string | null = null;
/** The editor's plugin of the server running, for shopView. */
let editorPlugin: { setShopView(view: ShopView): boolean } | null = null;
/** Which shop the pages show (shopView): kept for a server started after it is chosen. */
let shopView: ShopView = 'samples';
/** Told to stop: nothing more is started (warmRoute). */
let stopping = false;
/** The server of a start that failed, closed once the failure has been said (closeFailedStart). */
let unclosed: { close: () => Promise<void> } | null = null;
/** That server closing: a stop waits for it, as it would for a server that had started. */
let closing: Promise<void> | null = null;

/** Close the server a failed start left listening, whatever its close does: nothing it throws stands for the cause. */
function closeFailedStart() {
  const s = unclosed;
  unclosed = null;
  if (!s) return;
  try {
    closing = s.close().catch(() => undefined);
  } catch {
    closing = null;
  }
}
/** Holds the preview's hot updates while the editor publishes a batch of files (see publication-gate). */
let gate: PublicationGate | null = null;
/** Gives the server's memory back once it has gone quiet after some work (see idle-collect). */
let idle: IdleCollector | null = null;
/**
 * How long a new batch waits for the pages to show the one before (fetch its modules, apply them, say so), so it
 * replaces nothing they are still reading. Under the editor's own wait for the answer (HOLD_ACK_MS).
 */
const CATCH_UP_MS = 600;

/** How long a finished build's worker waits for the editor to end it before it goes on its own (see the build message). */
export const BUILT_EXIT_MS = 30_000;

/**
 * The benchmark's timing marks (scripts/perf/README.md): sent to the main process, which writes them to its trace, only
 * when the main process says its marks are on. Times are epoch ms on the clock the main process's trace uses.
 */
let marks = false;
const mark = (name: string) => {
  if (marks) post({ type: 'perf', name, at: performance.timeOrigin + performance.now() });
};
/** A counter of the preview's (`preview.<name>`), added to the main process's counters, only while marks are on. */
const count = (name: string, by = 1) => {
  if (marks) post({ type: 'perf-count', name: `preview.${name}`, by });
};

/**
 * Load the native binaries importing Vite loads (native-binaries.ts), as a step of their own before Vite's JavaScript
 * (#3439), through the project's own require: Vite's load of each is then the module already loaded, not a second one.
 * Each is named to the editor as its load begins, with which file it is (macOS remembers its check per file), and how
 * its load went once it has, so a start held up by one (macOS's security check of it) can say which, and a check known
 * stuck is known to work again only once that file has loaded. One that fails to load ends the step: Vite's own load
 * of it, which comes first, says what is wrong.
 */
function loadNativeBinaries(root: string) {
  let files: string[];
  try {
    files = viteNativeBinaries(root);
  } catch {
    return;
  }
  const req = createRequire(join(root, 'package.json'));
  for (const path of files) {
    const file = relative(root, path);
    let id: string | undefined;
    try {
      const s = statSync(path);
      if (s.isFile()) id = `${s.dev}:${s.ino}`;
    } catch {
      /* named without it */
    }
    post({ type: 'native', file, ...(id ? { id } : {}) });
    try {
      req(path);
    } catch {
      post({ type: 'native-loaded', file, ok: false });
      return;
    }
    post({ type: 'native-loaded', file, ok: true });
  }
}

/**
 * The tools the editor named for this run (project-tools.ts): Vite and its native binaries load from their install, by
 * its real path, as the project's own did. Never assumed to be in the project's folder.
 */
function toolsRoot(tools: ToolsRun | undefined): string {
  if (!tools || typeof tools.root !== 'string' || typeof tools.viteCache !== 'string')
    throw new Error('The editor did not say where the website tools are.');
  return canonicalDir(tools.root);
}

async function loadVite(root: string) {
  const req = createRequire(join(root, 'package.json'));
  const entry = req.resolve('vite');
  return (await import(pathToFileURL(entry).href)) as typeof import('vite');
}

/** SvelteKit writes the client route loader table under .svelte-kit. Vite's original URL can retain an old transform
 * after that file changes, even while a cache-busted request sees the new table. A newly added page then hydrates
 * against a missing loader or the wrong page. Refresh the table and its numbered modules together. */
function clientManifestPlugin(dir: string, external: string | null, held: PublicationGate): Plugin {
  const file = join(dir, PREVIEW_CLIENT_DIRECTORY, 'app.js');
  const alias = previewClientAlias(dir, external);
  const stamp = () => {
    try {
      const s = statSync(file);
      return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
    } catch {
      return '';
    }
  };
  const routes = () => {
    try {
      const source = readFileSync(file, 'utf8');
      // Only a route table change needs this invalidation. SvelteKit can rewrite app.js while an ordinary page or
      // component changes; invalidating for that rewrite turns an in-place hot update into a full page reload.
      return `${source.match(/export const nodes = \[([\s\S]*?)\];/)?.[1] ?? ''}\n${source.match(/export const dictionary = \{([\s\S]*?)\};/)?.[1] ?? ''}`;
    } catch {
      return '';
    }
  };
  return {
    name: 'siteorigin-client-manifest-freshness',
    enforce: 'pre',
    transform(_code, id) {
      held.primeClientModule(id);
    },
    configureServer(s) {
      let previousStamp = stamp();
      let previousRoutes = routes();
      const refresh = () => {
        const next = stamp();
        if (next === previousStamp) return;
        previousStamp = next;
        const nextRoutes = routes();
        if (nextRoutes === previousRoutes) return;
        previousRoutes = nextRoutes;
        invalidatePreviewRoutes(dir, s.environments.client.moduleGraph);
      };
      s.middlewares.use((req, _res, next) => {
        if (req.url && (req.method === 'GET' || req.method === 'HEAD')) {
          if (alias) req.url = alias(req.url);
          // A page opened immediately after a save can ask before the next check.
          if (req.url.includes(PREVIEW_CLIENT_DIRECTORY + 'app.js')) refresh();
          // Pasting the moment a page is picked can put the document request in the middle of the save.
          // Serve the frame's HTML from the same batch its scripts will read.
          if (req.headers['sec-fetch-dest'] === 'iframe') return held.afterBatch(next);
        }
        next();
      });
      const timer = setInterval(refresh, 200);
      timer.unref?.();
      s.httpServer?.once('close', () => clearInterval(timer));
    }
  };
}

/**
 * Start the browser's transforms of the home page's own modules (homeClientModules) and, through Vite's pre-transform of
 * what each imports, the modules under them. Asked as a browser's request is (`transformRequest`, which keeps the
 * server's file access rules, unlike Vite's warm-up), and kept by Vite until the file changes, as that request's would
 * be. A module that fails is left for the browser's own request to report. It is work, so the server collects nothing
 * while it runs (idle-collect).
 */
function warmHomeClient(s: unknown, dir: string, route: string, quiet: IdleCollector) {
  const client = (s as { environments?: { client?: { transformRequest(url: string): Promise<unknown> } } }).environments?.client;
  if (!client) return;
  quiet.activity();
  const urls = homeClientModules(join(dir, '.siteorigin', 'cache', 'dev', 'src', 'routes'), route);
  void Promise.allSettled(urls.map((url) => client.transformRequest(url))).then(() => quiet.activity());
}

/**
 * Compile for the server what showing the page at `route` will ask for, ahead of it being opened (a page pointed at in
 * the editor's list: warmRouteModules). Only while no save is on its way to the pages, and only on this server: it
 * stops when either changes. It is work, so the server collects nothing while it runs (idle-collect).
 */
function warmRoute(s: unknown, dir: string, route: string, quiet: IdleCollector) {
  const ssr = (s as { environments?: { ssr?: Partial<WarmServer> } }).environments?.ssr;
  const urls = homeClientModules(join(dir, '.siteorigin', 'cache', 'dev', 'src', 'routes'), route);
  const held = gate;
  const go = () => !stopping && server === s && gate === held && held !== null && held.idle();
  if (!ssr?.moduleGraph || !ssr.transformRequest || !urls.length || !go()) return;
  const end = quiet.begin();
  const { moduleGraph, transformRequest } = ssr;
  void warmRouteModules({ moduleGraph, transformRequest: (url) => transformRequest.call(ssr, url) }, urls, go).finally(end);
}

/**
 * Vite, SvelteKit and process.cwd() must all name the project the same way. They resolve links on their own, so a
 * project reached through one (macOS: /var is /private/var) would otherwise fail with paths that do not match.
 */
function useRealProjectDir(dir: string): string {
  const real = canonicalDir(dir);
  process.chdir(real);
  return real;
}

async function start(dir: string, tools: ToolsRun, publicationTempPrefix: string, wantedPort = 0, packaged = true, compileCache?: string) {
  // Once the folder is moved, renamed or deleted, nothing this server runs makes it again at its old address (#1454).
  guardProjectFolder(dir);
  const root = toolsRoot(tools);
  // Tools kept outside the project are served from where they really are, and nothing else there (previewFsPolicy).
  const external = externalTools(dir, root);
  const site = JSON.parse(await readFile(join(dir, 'siteorigin/site.json'), 'utf8')) as { homePageId: string };
  const home = JSON.parse(await readFile(join(dir, 'siteorigin/pages', `${site.homePageId}.json`), 'utf8')) as { route: string };
  // macOS checks a native binary the first time anything loads it (syspolicyd), which stuck never ends: loaded as a step
  // of their own there, a start held up by that check says so (#3439). Elsewhere they load with Vite, as they always have.
  if (process.platform === 'darwin') {
    step('natives');
    loadNativeBinaries(root);
  }
  step('loading');
  post({ type: 'trace', message: `loading Vite for ${dir}` });
  // Node loads the tools and the Vite config. Vite then has to keep the same links for its own imports.
  const alias = previewToolAlias(dir, external);
  const hook =
    alias &&
    registerHooks({
      resolve(specifier, context, next) {
        const resolved = next(specifier, context);
        const url = alias(resolved.url);
        return url === resolved.url ? resolved : { ...resolved, url };
      }
    });
  const vite = await loadVite(root);
  mark('runtime.viteLoaded');
  step('creating');
  post({ type: 'trace', message: `Vite ${vite.version ?? ''} loaded; creating the server` });
  const ignored = unwatched(dir, process.platform, publicationTempPrefix);
  const held = createPublicationGate({ root: dir, ignored, ...(marks ? { count, mark } : {}) });
  // Never while a request is being answered or a save is on its way to the pages, and only once the heap has grown.
  const growth = heapGrowth(IDLE_COLLECT.growthBytes);
  const quiet = createIdleCollector({
    quietMs: IDLE_COLLECT.quietMs,
    collect: () => collectGarbage().then(growth.reset),
    blocked: () => !held.idle(),
    worth: growth.grown
  });
  idle = quiet;
  // Starting is work too: nothing is collected before the server listens, and nothing at all if it never does.
  const starting = quiet.begin();
  // Its parts are traced as each begins, and their times sent on with the server created (create-timing.ts, #3416).
  const timer = createTimer((message) => post({ type: 'trace', message }));
  try {
    // Resolved first, then created from what was resolved, as createServer does: so the config's resolution, which
    // ends with its configResolved hooks all waited for at once, is timed apart from the server's setup.
    const compiler =
      compileCache && external ? previewCompiler(dir, root, compileCache, marks ? () => count('compileHits') : undefined) : undefined;
    const resolving = vite.resolveConfig(
      {
        root: dir,
        configFile: join(dir, 'vite.config.js'),
        ...(alias ? { resolve: { preserveSymlinks: true } } : {}),
        // The project's own, wherever its tools are (project-tools.ts): relative, so Vite resolves it from this root.
        cacheDir: tools.viteCache,
        logLevel: 'warn',
        clearScreen: false,
        plugins: [
          ...timer.plugins,
          {
            ...(editorPlugin = devPlugin(
              dir,
              marks ? count : undefined,
              marks
                ? {
                    pageAsked: () => mark('runtime.previewPageAsked'),
                    pageAnswered: () => mark('runtime.previewPageAnswered'),
                    moduleLoaded: () => mark('runtime.previewModuleLoaded')
                  }
                : undefined,
              shopView
            )),
            configResolved: compiler?.configResolved
          },
          clientManifestPlugin(dir, external, held),
          framePolicyPlugin(frameAncestorsCsp(packaged)),
          liveGuestPlugin(),
          // There whether marks are on or not: the plugins' names key Vite's dependency cache (first-page.ts).
          firstPagePlugin(marks, (asked, answered) => {
            post({ type: 'perf', name: 'runtime.firstRequest', at: asked });
            post({ type: 'perf', name: 'runtime.firstResponse', at: answered });
          }),
          idleCollectPlugin(quiet),
          crossDrivePlugin(dir, vite.isFileLoadingAllowed)
        ],
        server: {
          host: '127.0.0.1',
          // Port 0: the operating system picks a free port when the server binds, so nothing can take it in between.
          port: wantedPort,
          strictPort: true,
          cors: false,
          open: false,
          watch: { ignored },
          // A batch of files the editor publishes reaches the page as one update.
          hotUpdateEnvironments: held.hotUpdateEnvironments,
          fs: previewFsPolicy(dir, external ?? undefined)
        },
        customLogger: {
          info: (m: string) => post({ type: 'log', level: 'info', message: m }),
          warn: (m: string) => post({ type: 'log', level: 'warn', message: m }),
          warnOnce: (m: string) => post({ type: 'log', level: 'warn', message: m }),
          error: (m: string) => post({ type: 'log', level: 'error', message: m }),
          clearScreen: () => {},
          hasErrorLogged: () => false,
          hasWarned: false
        }
      } as never,
      'serve'
    );
    const resolved = await resolving.finally(() => {
      hook?.deregister();
      compiler?.stop();
    });
    timer.resolved();
    const s = await vite.createServer(resolved);
    mark('runtime.serverCreated');
    const parts = timer.done();
    post({ type: 'create-parts', parts });
    step('listening');
    post({
      type: 'trace',
      message: `server created in ${formatMs(parts.reduce((all, p) => all + p.ms, 0))} (${formatParts(parts)}); listening`
    });
    held.attach(s as unknown as GateServer);
    gate = held;
    const ws = (s as unknown as { ws: Ws }).ws;
    ws.on('siteorigin:opening', (session) => {
      if (typeof session === 'string') held.opening(session);
    });
    ws.on('siteorigin:loaded', (session, client) => {
      if (typeof session === 'string') held.loaded(session, client);
    });
    // The bridge says which batch its page shows once it has applied it.
    ws.on('siteorigin:applied', (data) => {
      quiet.activity();
      held.applied(Number((data as { batch?: unknown } | null)?.batch));
    });
    await s.listen();
    // The benchmark's marks of the first page's wait, in three (#4402): the server bound, the page first served
    // (`runtime.firstPageRendered`), and its loaders found in the browser's manifest (`runtime.clientNodesReady`), which
    // the editor's `runtime.ready` follows once it hears of it.
    mark('runtime.listening');
    server = s as never;
    serverDir = dir;
    const addr = (s.httpServer as { address(): { port: number } | string | null } | null)?.address();
    const bound = addr && typeof addr === 'object' ? addr.port : wantedPort;
    const url = `http://127.0.0.1:${bound}`;
    step('first-page');
    post({ type: 'trace', message: `listening at ${url}; waiting for ${home.route} to answer` });
    // A cold first page can take a while to compile: waited for inside the step's own limit, so what it last got is
    // the cause the editor shows if it never comes, rather than a step that ran out of time.
    await waitForPreviewPage(url, home.route, fetch, PREVIEW_FIRST_PAGE.timeoutMs, {
      ...PREVIEW_FIRST_PAGE,
      rendered: () => mark('runtime.firstPageRendered')
    });
    mark('runtime.clientNodesReady');
    post({ type: 'trace', message: `${home.route} answered` });
    post({ type: 'ready', url });
    // The canvas loads the home page next, module by module, one import deep at a time: what it will ask for is
    // transformed from now, ahead of it, while the browser fetches and runs what it already has.
    warmHomeClient(s, dir, home.route, quiet);
    // Limit the cache to startup. Late imports and edits still compile normally.
    if (compiler) setTimeout(compiler.finish, 1200).unref();
  } catch (e) {
    timer.done();
    // Closed only once the failure has been said (#3264): the editor stops this process when it hears it, and the stop
    // waits for the close.
    unclosed = server;
    server = null;
    gate = null;
    quiet.dispose();
    throw e;
  } finally {
    starting();
  }
}

/** How many of Vite's own progress lines a failed build keeps, so the lines just before the failure explain it. */
const INFO_KEPT = 60;
/** What a failed build keeps of its warnings and errors: each entry's start, and the last few hundred entries. */
const LOG_ENTRY = 4000;
const LOG_KEPT = 300;
const LOG_ERRORS = 100;

function keep(list: string[], message: string, max = LOG_KEPT) {
  // Masked before it is cut, so a credential cannot be left half-hidden at the cut.
  const text = maskSecrets(message);
  list.push(text.length > LOG_ENTRY ? `${text.slice(0, LOG_ENTRY)}…` : text);
  if (list.length > max) list.shift();
}

/** Let what the build wrote to its own streams leave the process before it reports and exits. */
async function flushOutput() {
  const flush = (stream: NodeJS.WriteStream) =>
    new Promise<void>((done) => {
      try {
        stream.write('', () => done());
      } catch {
        done();
      }
    });
  await Promise.race([Promise.all([flush(process.stdout), flush(process.stderr)]), new Promise((done) => setTimeout(done, 2000))]);
}

async function build(dir: string, tools: ToolsRun, bundled = false) {
  const logs: string[] = [];
  // Errors keep their own room, so a flood of warnings cannot push one out.
  const errors: string[] = [];
  // Progress lines are only read when the build fails; a successful build reports warnings and errors alone.
  const info: string[] = [];
  let packages: ReturnType<typeof bundlePackages> | null = null;
  try {
    // An adapter's links must not need Windows' symbolic-link privilege (windows-links).
    allowLinksWithoutPrivilege();
    // Finding the project and loading its Vite are part of the build: a failure there is a build failure.
    const real = useRealProjectDir(dir);
    const vite = await loadVite(toolsRoot(tools));
    if (bundled) packages = bundlePackages(real);
    // Multi-environment build, equivalent to the `vite build` command.
    const builder = await vite.createBuilder({
      root: real,
      configFile: join(real, 'vite.config.js'),
      cacheDir: tools.viteCache,
      logLevel: 'warn',
      clearScreen: false,
      plugins: [crossDrivePlugin(real, null), ...(packages ? [packages.plugin] : [])],
      customLogger: {
        info: (m: string) => keep(info, m, INFO_KEPT),
        warn: (m: string) => keep(logs, m),
        warnOnce: (m: string) => keep(logs, m),
        error: (m: string) => keep(errors, m, LOG_ERRORS),
        clearScreen: () => {},
        hasErrorLogged: () => false,
        hasWarned: false
      }
    } as never);
    await builder.buildApp();
    post({ type: 'built', ok: true, logs: [...logs, ...errors] });
  } catch (e) {
    // A package that can't be bundled is the cause itself, not the bundler's account of the plugin that found it.
    const failure = serializeBuildError(packages?.refusal() ?? e);
    await flushOutput();
    post({ type: 'built', ok: false, error: failure.message, failure, logs: [...info, ...logs, ...errors] });
  }
}

port.on(
  'message',
  (ev) =>
    void (async () => {
      const m = ev.data;
      // A save on its way (its hold, its release, its revision) is work the server collects after.
      idle?.activity();
      try {
        if (m.type === 'start') {
          // Vite's debug output, which the main process asks for only when the author opted into it (#3416), goes to the
          // trace, never the server's log. Set up before Vite loads, as its debug package writes from the moment it does.
          if (process.env.DEBUG) routeDebugOutput(process.stderr as never, (record) => post({ type: 'vite-debug', message: record }));
          marks = m.perf === true;
          if (isShopView(m.shopView)) shopView = m.shopView;
          mark('runtime.started');
          try {
            await start(useRealProjectDir(m.dir), m.tools, m.publicationTempPrefix, m.port, m.packaged !== false, m.compileCache);
          } catch (e) {
            // The start itself failed, unlike an error reported while it goes on (reportUncaught), which it may survive.
            // Read as the serializer reads it: whatever was thrown, even nothing, is the start's failure.
            let message = 'The preview could not start.';
            try {
              const failure = serializeBuildError(e);
              message = failure.stack ?? failure.message;
            } catch {
              /* unreadable: the failure is said all the same */
            }
            post({ type: 'start-failed', message });
            closeFailedStart();
          }
        }
        // The editor waits for this, so it never runs ahead of the batch's own update.
        else if (m.type === 'revision') {
          const send = (batch = 0) => {
            // The pages fetch what the batch changed from here: quiet is counted from now, not from the hold.
            idle?.activity();
            server?.ws.send({ type: 'custom', event: 'siteorigin:revision', data: { revision: m.revision, batch } });
            // Vite has the revision's files now: what a page loads from here is that revision (a live session's guests reload).
            if (server) post({ type: 'published', revision: m.revision, ticket: m.ticket });
          };
          if (gate) gate.revision(send);
          else send();
        }
        // Answered once held, so the editor replaces no file before the watcher's events wait here; and once the pages
        // show the batch before, so it replaces nothing they are still fetching for that one.
        else if (m.type === 'hold') {
          const held = gate;
          const asked = performance.now();
          const caughtUp = !held || (await held.caughtUp(CATCH_UP_MS));
          if (marks) {
            const waited = performance.now() - asked;
            count('catchUpMs', waited);
            if (!caughtUp) count('catchUpCapped');
          }
          held?.hold(m.id);
          post({ type: 'held', id: m.id });
        } else if (m.type === 'release') gate?.release(m.id, Array.isArray(m.files) ? m.files : []);
        else if (m.type === 'shopView') {
          if (!isShopView(m.view)) return;
          shopView = m.view;
          // The connection module is read again, as a file of a save is: through the gate when a batch is held, so the
          // revision the editor sends next is published once the pages have it.
          // Its bytes are unchanged, so a save that just published it must not take this report for a repeat.
          if (editorPlugin?.setShopView(m.view) && server && serverDir) {
            const file = join(serverDir, ...SHOP_CONNECTION_PATH.split('/'));
            gate?.news(file);
            (server as unknown as { watcher: { emit(event: string, path: string): boolean } }).watcher.emit('change', file);
          }
        } else if (m.type === 'warmRoute') {
          if (server && serverDir && idle && typeof m.route === 'string') warmRoute(server, serverDir, m.route, idle);
        } else if (m.type === 'build') {
          await build(m.dir, m.tools, m.bundlePackages);
          // The editor ends this worker once it has the result. Exiting here instead could lose it: on Windows the message
          // is still being written when the process goes, and the build read as one that exited without a word. Only a
          // worker nobody ended goes on its own, long after.
          setTimeout(() => process.exit(0), BUILT_EXIT_MS).unref();
        } else if (m.type === 'serve-built') {
          // Run from the folder the main process chose for it (the worker's cwd), never the build being delivered.
          const { url } = await serveBuilt(canonicalDir(m.dir));
          post({ type: 'serving', url });
        } else if (m.type === 'stop') {
          stopping = true;
          idle?.dispose();
          gate?.close();
          await (server?.close() ?? closing);
          process.exit(0);
        }
      } catch (e) {
        post({ type: 'error', message: (e as Error).stack ?? String(e) });
      }
    })()
);

/** An error nothing caught: reported as the serializer read it, since reading it again could throw. */
function reportUncaught(e: unknown) {
  const failure = serializeBuildError(e);
  post({ type: 'error', message: failure.stack ?? failure.message, failure });
}
process.on('uncaughtException', reportUncaught);
process.on('unhandledRejection', reportUncaught);
