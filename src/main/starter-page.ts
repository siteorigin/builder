/**
 * A new project's home page before its preview can run (#3832): the site as the starter made it, served from memory
 * on this computer for the hidden window that pictures pages (main/kept-page-capture), so the canvas can show it in
 * the outline's place while the website tools are set up and the preview starts, as a reopened project shows the page
 * kept from its last opening (#1766).
 *
 * The page is the editor's own variant of it, as the preview serves it: the project's instrumented files, compiled
 * for the browser by the app's own Svelte (the version the website's tools install), mounted as the preview's page is
 * (the layout around the page, the bridge in it), with the app's copy of Svelte's runtime, the project's own static
 * files and fonts, and stand-ins for the few SvelteKit modules the generated files ask for. Nothing is prerendered
 * and nothing guessed: the header measures whether its links fit, entrances settle and fonts load just as they will
 * in the preview, so the picture is what a picture kept of the live page would be.
 *
 * The server answers only on this computer's loopback address, and only a request that carries the secret it was
 * started with, which the hidden window adds to its requests. It serves what one opening needs and is closed once the
 * picture has done its part.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { promises as fs, readFileSync, realpathSync } from 'node:fs';
import { dirname, extname, join, posix, relative, isAbsolute, sep } from 'node:path';
import type { AddressInfo } from 'node:net';
import { pageFile } from '@generator/index';
import type { ProjectState } from '@shared/types';
import { HIDE_FRAME_SCROLLBAR_JS } from '@shared/preview-frame';
import { svelteCompiler } from './lazy-packages';
// The bridge with every module it imports, as one script, as the preview's server serves it (scripts/browser-bundle.ts).
import bridgeSource from '../runtime/bridge.client.js?bundle';

/** The header every request for the page must carry, with the server's secret. */
export const STARTER_PAGE_HEADER = 'x-siteorigin-starter-page';

/** Where the server's own modules are, apart from the project's files. */
const OWN = '/@siteorigin-starter/';
const SVELTE = '/@siteorigin-svelte/';
const BRIDGE = `${OWN}bridge.js`;
const BOOT = `${OWN}boot.js`;
const ROOT = `${OWN}root.js`;
const CSS = `${OWN}css.js`;
const LAYOUT = 'src/routes/+layout.svelte';

/** The fonts the site's stylesheets name, written into the project as it was made. */
const FONTS_DIR = 'src/lib/siteorigin/fonts';

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8'
};

/**
 * The project file of the page a new project's editor opens first, when the starter's page can be shown before the
 * preview runs: its home page at the site's root, made by the layout and the page alone. A page that loads data of its
 * own (a `+page.js` or server load), or a layout that does, is shown only by the preview.
 */
export function starterHomeFile(state: ProjectState, files: ReadonlyMap<string, string>): string | null {
  const home = state.pages[state.site.homePageId];
  if (!home || home.route !== '/') return null;
  const file = pageFile(home);
  if (file !== 'src/routes/+page.svelte' || !files.has(file) || !files.has(LAYOUT) || !files.has('src/app.html')) return null;
  const loads = [
    'src/routes/+page.js',
    'src/routes/+page.ts',
    'src/routes/+page.server.js',
    'src/routes/+page.server.ts',
    'src/routes/+layout.server.js',
    'src/routes/+layout.server.ts',
    'src/routes/+layout.ts'
  ];
  if (loads.some((f) => files.has(f))) return null;
  const layoutJs = files.get('src/routes/+layout.js');
  if (layoutJs !== undefined && /\bload\b/.test(layoutJs)) return null;
  return file;
}

/** Where the app's own Svelte is, and the one module of another package its runtime imports. */
export interface SvelteRuntime {
  /** The `svelte` package's folder. */
  dir: string;
  /** Its `exports`, as its package.json gives them. */
  exports: Record<string, unknown>;
  /** The browser build of `clsx`, which Svelte's runtime imports. */
  clsx: string;
}

let runtime: SvelteRuntime | null = null;
/** The app's own Svelte, found once. */
export function svelteRuntime(): SvelteRuntime {
  if (runtime) return runtime;
  const req = createRequire(import.meta.url);
  const pkgFile = req.resolve('svelte/package.json');
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { exports: Record<string, unknown> };
  const fromSvelte = createRequire(pkgFile);
  const clsxMain = fromSvelte.resolve('clsx');
  runtime = { dir: dirname(pkgFile), exports: pkg.exports, clsx: join(dirname(clsxMain), 'clsx.mjs') };
  return runtime;
}

/** The browser's entry of each of Svelte's modules a compiled page may import, by name, for the page's import map. */
export function svelteImports(rt: SvelteRuntime): Record<string, string> {
  const map: Record<string, string> = {};
  for (const [sub, target] of Object.entries(rt.exports)) {
    if (sub === './package.json' || sub.startsWith('./compiler')) continue;
    const entry =
      typeof target === 'string'
        ? target
        : target && typeof target === 'object'
          ? ((target as Record<string, unknown>).browser ?? (target as Record<string, unknown>).default)
          : null;
    if (typeof entry !== 'string' || !entry.startsWith('./src/') || !entry.endsWith('.js')) continue;
    map[sub === '.' ? 'svelte' : `svelte/${sub.slice(2)}`] = SVELTE + entry.slice(2);
  }
  // Imported by Svelte's runtime itself, through its package's own imports.
  map['#client/constants'] = `${SVELTE}src/internal/client/constants.js`;
  map['esm-env'] = `${OWN}esm-env.js`;
  map['clsx'] = `${OWN}clsx.js`;
  return map;
}

/** Words no export may be named. */
const RESERVED = new Set(
  'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval'.split(
    ' '
  )
);

/** The names the project's modules and the bridge import from `module`, for its stand-in to offer each of them. */
function importedNames(sources: Iterable<string>, module: string): Set<string> {
  const names = new Set<string>();
  const from = new RegExp(`import\\s*\\{([^}]*)\\}\\s*from\\s*['"]${module.replace(/[$/]/g, (c) => `\\${c}`)}['"]`, 'g');
  for (const source of sources)
    for (const m of source.matchAll(from))
      for (const part of m[1].split(',')) {
        const name = part
          .trim()
          .split(/\s+as\s+/)[0]
          ?.trim();
        if (name && /^[A-Za-z_$][\w$]*$/.test(name) && !RESERVED.has(name)) names.add(name);
      }
  return names;
}

/** A module exporting `known` as given, and every other name in `wanted` as a function that does nothing. */
function standIn(known: Record<string, string>, wanted: Set<string>): string {
  const lines = Object.entries(known).map(([name, value]) => `export const ${name} = ${value};`);
  for (const name of wanted) if (!Object.hasOwn(known, name)) lines.push(`export const ${name} = () => {};`);
  return lines.join('\n') + '\n';
}

/** SvelteKit's `$app` modules as the page at `route` needs them before anything navigates: no data, no navigation. */
export function appModules(route: string, sources: Iterable<string>): Record<string, string> {
  const all = [...sources];
  const noop = '() => {}';
  return {
    state: standIn(
      {
        page: `{ url: new URL(location.href), params: {}, route: { id: ${JSON.stringify(route)} }, status: 200, error: null, data: {}, form: undefined, state: {} }`,
        navigating: '{ from: null, to: null, type: null, willUnload: undefined, delta: undefined, complete: undefined }',
        updated: '{ current: false, check: async () => false }'
      },
      importedNames(all, '$app/state')
    ),
    paths: standIn(
      {
        base: "''",
        assets: "''",
        asset: "(p) => (String(p).startsWith('/') ? String(p) : '/' + p)",
        resolve: '(p) => p',
        resolveRoute: '(p) => p'
      },
      importedNames(all, '$app/paths')
    ),
    navigation: standIn(
      Object.fromEntries(
        ['afterNavigate', 'beforeNavigate', 'onNavigate', 'disableScrollHandling', 'pushState', 'replaceState', 'preloadCode']
          .map((n) => [n, noop])
          .concat([
            ['goto', 'async () => {}'],
            ['invalidate', 'async () => {}'],
            ['invalidateAll', 'async () => {}'],
            ['refreshAll', 'async () => {}'],
            ['preloadData', "async () => ({ type: 'loaded', status: 200, data: {} })"]
          ])
      ),
      importedNames(all, '$app/navigation')
    ),
    environment: standIn({ browser: 'true', dev: 'false', building: 'false', version: "''" }, importedNames(all, '$app/environment'))
  };
}

/**
 * The page's document: the project's app.html with the page's import map, its scripts marked as running (as the
 * layout's own head script marks a page a visitor's browser runs), and the module that mounts the page where
 * SvelteKit's body goes.
 */
export function starterDocument(appHtml: string, imports: Record<string, string>): string {
  const head = [
    `<script type="importmap">${JSON.stringify({ imports }).replace(/</g, '\\u003c')}</script>`,
    '<script>document.documentElement.classList.add("so-js");</script>',
    // Laid out at its window's whole width before its modules run, as the preview's pages are (#4138).
    `<script>${HIDE_FRAME_SCROLLBAR_JS}</script>`
  ].join('\n');
  return appHtml
    .replace('%sveltekit.head%', head)
    .replace('%sveltekit.body%', `<script type="module" src="${BOOT}"></script>`)
    .replace(/%sveltekit\.assets%/g, '')
    .replace(/%sveltekit\.[\w.]+%/g, '');
}

/** The module that mounts the page in place of the script that loads it, inside the body's wrapper. */
const bootModule = `import { mount } from 'svelte';
import Root from '${ROOT}';
const script = document.querySelector('script[src="${BOOT}"]');
const target = script?.parentElement ?? document.body;
script?.remove();
mount(Root, { target, props: {} });
`;

/** The page inside its layout, as SvelteKit's own root places them. */
const ROOT_SOURCE = `<script>
\timport Layout from '/${LAYOUT}';
\timport Page from '/src/routes/+page.svelte';
</script>

<Layout data={{}}><Page data={{}} /></Layout>
`;

/** A stylesheet a module imports, put in the head as the preview's server puts one when the module runs. */
const cssModule = (href: string) =>
  `const l = document.createElement('link');\nl.rel = 'stylesheet';\nl.href = ${JSON.stringify(href)};\ndocument.head.append(l);\n`;

/**
 * `code`, a module of the project's at `path`, as the browser loads it here: each stylesheet it imports put in the head
 * when it runs (the bridge's virtual module is mapped to its address here by the page's import map).
 */
export function browserModule(path: string, code: string): string {
  return code.replace(/^([ \t]*)import\s+(['"])([^'"]+\.css)\2;?/gm, (_, indent: string, _q: string, spec: string) => {
    const href = spec.startsWith('.')
      ? posix.join(posix.dirname('/' + path), spec)
      : spec.startsWith('$lib/')
        ? '/src/lib/' + spec.slice(5)
        : spec;
    return `${indent}import ${JSON.stringify(`${CSS}?href=${encodeURIComponent(href)}`)};`;
  });
}

export interface StarterPageServer {
  /** The server's address, as the hidden window is given it. */
  origin: string;
  /** The header and secret each of the page's requests carries. */
  headers: Record<string, string>;
  /** The project's files the page was given from disk (its pictures and fonts), by project path. */
  diskReads: ReadonlySet<string>;
  /** Stop serving the page. */
  close(): void;
}

export interface StarterPageOptions {
  /** The project's folder: its static files and fonts are read from it. */
  dir: string;
  /** The project's instrumented files, as the preview is given them. */
  files: ReadonlyMap<string, string>;
  /** The page's address. */
  route: string;
  /** Told why a request could not be answered, for the app's trace. */
  trace?: (message: string) => void;
}

/**
 * A file of the app's own Svelte at `rel` inside its package: named plainly, nothing to resolve (the package may be inside
 * the app's archive, where links and real paths mean nothing).
 */
function appFile(root: string, rel: string): string | null {
  const segs = rel.split('/');
  return segs.every((seg) => seg && seg !== '.' && seg !== '..' && !seg.includes('\\') && !seg.includes(':')) ? join(root, ...segs) : null;
}

/** Whether `inner` is a path inside `outer`. */
const inside = (outer: string, inner: string) => {
  const r = relative(outer, inner);
  return !!r && !r.startsWith('..') && !isAbsolute(r) && !r.split(sep).includes('..');
};

/** A file of the project's folder `dir` at `rel` inside its folder `root` (no link out of either), or null. */
function fileInside(dir: string, root: string, rel: string): string | null {
  if (!rel || rel.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) return null;
  try {
    const realDir = realpathSync.native(dir);
    const realRoot = realpathSync.native(join(dir, ...root.split('/')));
    const real = realpathSync.native(join(realRoot, ...rel.split('/')));
    return inside(realDir, realRoot) && inside(realRoot, real) ? real : null;
  } catch {
    return null;
  }
}

/** Serve a new project's home page from memory, for the hidden window that pictures it. */
export async function serveStarterPage(opts: StarterPageOptions): Promise<StarterPageServer> {
  const { files, dir, route } = opts;
  const secret = randomBytes(24).toString('hex');
  const diskReads = new Set<string>();
  const rt = svelteRuntime();
  const imports = {
    ...svelteImports(rt),
    '$app/state': `${OWN}app/state.js`,
    '$app/paths': `${OWN}app/paths.js`,
    '$app/navigation': `${OWN}app/navigation.js`,
    '$app/environment': `${OWN}app/environment.js`,
    '$lib/': '/src/lib/',
    'virtual:siteorigin-bridge': BRIDGE
  };
  // Read from the modules alone: the site's own text (its name, in its manifest) is never taken for an import.
  const app = appModules(route, [
    ...[...files].filter(([path]) => path.startsWith('src/') && /\.(svelte|js)$/.test(path)).map(([, source]) => source),
    bridgeSource
  ]);
  const document = starterDocument(files.get('src/app.html') ?? '', imports);
  /** Each project module compiled once, the first time it is asked for. */
  const compiled = new Map<string, string>();
  const compile = (path: string): string | null => {
    const known = compiled.get(path);
    if (known !== undefined) return known;
    const source = files.get(path);
    if (source === undefined) return null;
    let code = source;
    if (path.endsWith('.svelte'))
      code = svelteCompiler().compile(source, { filename: path, generate: 'client', runes: true, css: 'injected', dev: false }).js.code;
    else if (path.endsWith('.svelte.js'))
      code = svelteCompiler().compileModule(source, { filename: path, generate: 'client', dev: false }).js.code;
    else if (!path.endsWith('.js')) return null;
    code = browserModule(path, code);
    compiled.set(path, code);
    return code;
  };
  const ownModules: Record<string, () => string> = {
    [BOOT]: () => bootModule,
    [ROOT]: () =>
      browserModule(
        'src/routes/root.svelte',
        svelteCompiler().compile(ROOT_SOURCE, { filename: 'root.svelte', generate: 'client', runes: true, css: 'injected', dev: false }).js
          .code
      ),
    [BRIDGE]: () => bridgeSource,
    [`${OWN}esm-env.js`]: () => 'export const BROWSER = true;\nexport const DEV = false;\nexport const NODE = false;\n',
    [`${OWN}app/state.js`]: () => app.state,
    [`${OWN}app/paths.js`]: () => app.paths,
    [`${OWN}app/navigation.js`]: () => app.navigation,
    [`${OWN}app/environment.js`]: () => app.environment
  };

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(body);
  };
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers[STARTER_PAGE_HEADER] !== secret) return send(res, 403, 'text/plain', 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'text/plain', 'Method not allowed');
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://starter.page');
    } catch {
      return send(res, 400, 'text/plain', 'Bad request');
    }
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      return send(res, 400, 'text/plain', 'Bad request');
    }
    if (path === route) return send(res, 200, TYPES['.html'], document);
    const own = ownModules[path];
    if (own) return send(res, 200, TYPES['.js'], own());
    if (path === CSS) return send(res, 200, TYPES['.js'], cssModule(url.searchParams.get('href') ?? ''));
    if (path === `${OWN}clsx.js`) return send(res, 200, TYPES['.js'], await fs.readFile(rt.clsx));
    if (path.startsWith(SVELTE)) {
      const rel = path.slice(SVELTE.length);
      const file = rel.startsWith('src/') && rel.endsWith('.js') ? appFile(rt.dir, rel) : null;
      const body = file ? await fs.readFile(file).catch(() => null) : null;
      return body ? send(res, 200, TYPES['.js'], body) : send(res, 404, 'text/plain', 'Not found');
    }
    const rel = path.slice(1);
    if (rel.startsWith('src/')) {
      if (rel.endsWith('.css') && files.has(rel)) return send(res, 200, TYPES['.css'], files.get(rel)!);
      // A module named without its extension, as a module of the site's own may be.
      const found = [rel, `${rel}.js`, `${rel}/index.js`].find((f) => files.has(f));
      const code = found ? compile(found) : null;
      if (code !== null) return send(res, 200, TYPES['.js'], code);
      if (rel.startsWith(FONTS_DIR + '/')) {
        const file = fileInside(dir, FONTS_DIR, rel.slice(FONTS_DIR.length + 1));
        if (file) diskReads.add(rel);
        if (file) return send(res, 200, TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', await fs.readFile(file));
      }
      return send(res, 404, 'text/plain', 'Not found');
    }
    // The site's static files: those generated with it, then those written into its folder (its pictures).
    const generated = files.get(`static/${rel}`);
    if (generated !== undefined) return send(res, 200, TYPES[extname(rel).toLowerCase()] ?? 'application/octet-stream', generated);
    const file = fileInside(dir, 'static', rel);
    if (file) diskReads.add(`static/${rel}`);
    if (file) return send(res, 200, TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream', await fs.readFile(file));
    return send(res, 404, 'text/plain', 'Not found');
  };
  const server = createServer((req, res) => {
    answer(req, res).catch((e: unknown) => {
      opts.trace?.(`could not answer ${req.url}: ${e instanceof Error ? e.message : String(e)}`);
      if (!res.headersSent) send(res, 500, 'text/plain', 'Not available');
      else res.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  // Never what keeps the app running.
  server.unref();
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    headers: { [STARTER_PAGE_HEADER]: secret },
    diskReads,
    close() {
      server.close();
      server.closeAllConnections();
    }
  };
}
