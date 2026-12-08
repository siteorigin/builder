/**
 * A full site's build as Netlify takes it (#2528): SvelteKit's `adapter-netlify` output packaged the way Netlify's own
 * build packages it (`zip-it-and-ship-it`), so it deploys by digest without Netlify building anything.
 *
 * The build (provider.ts, ServerBuildArtifact) comes in three parts:
 * - `assets`: the publish folder, each path the address it is served at (prerendered pages, client assets, and the
 *   `_headers` and `_redirects` the adapter copies in).
 * - `server`: the root of every function's bundle. Each entry is a function's module (the adapter's
 *   `.netlify/v1/functions/sveltekit-render.mjs`), named by its file name, and the files are everything the functions
 *   load: the bundle holds nothing else, and has no `node_modules` to find a package in. The adapter's own server code
 *   imports SvelteKit and its packages by name and leaves them to Netlify's build (#2992), so the starter's
 *   vite.config.js bundles it for a publish from the app, and a module that still imports a package, or a file the
 *   build does not have, stops the publish (`unloadable`). Its `.js` files are ES modules, as SvelteKit writes them:
 *   without a `package.json` at its root, one saying so (`"type": "module"`) is added, as Lambda's Node.js does not guess.
 * - `config`: at most `config.json`, the Frameworks API's configuration (`.netlify/v1/config.json`), whose headers go
 *   out as `_headers` rules.
 *
 * Each function is a v2 function (a default export taking a Request), zipped with Netlify's runtime bootstrap
 * (`@netlify/serverless-functions-api`, pinned to the version `zip-it-and-ship-it` ships) and an entry point that hands
 * it the module, and routed by the module's own `export const config`: its `path`, `excludedPath` and `preferStatic`,
 * so a prerendered page or a file is served as it is, and the function answers every other address.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { dirname, join, posix } from 'node:path';
import { acorn } from '../lazy-packages';
import { ThreadTaskError, type ThreadPool } from '../thread-pool';
import { zipEntries } from '../zip';
import { scanModuleLoads, type ModuleLoad, type ModuleScan } from './module-loads';
import { HostingError, type DeployFile, type ServerBuildArtifact } from './provider';

export type { ModuleLoad } from './module-loads';

/** Netlify's runtime for v2 functions, as its packager puts it in each function's bundle. */
export interface NetlifyBootstrap {
  /** The module `@netlify/serverless-functions-api` exports, written into the bundle as `___netlify-bootstrap.mjs`. */
  source: Buffer;
  version: string;
}

const BOOTSTRAP_PACKAGE = '@netlify/serverless-functions-api';

let bootstrapLoad: Promise<NetlifyBootstrap> | null = null;

/** The bootstrap the app ships, read once from its package. */
export function loadNetlifyBootstrap(): Promise<NetlifyBootstrap> {
  bootstrapLoad ??= (async () => {
    const pkgPath = createRequire(import.meta.url).resolve(`${BOOTSTRAP_PACKAGE}/package.json`);
    const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8')) as Record<string, unknown>;
    if (pkg.name !== BOOTSTRAP_PACKAGE || typeof pkg.version !== 'string' || typeof pkg.main !== 'string')
      throw new Error('Netlify’s function runtime could not be read.');
    return { source: await fs.readFile(join(dirname(pkgPath), pkg.main)), version: pkg.version };
  })();
  bootstrapLoad.catch(() => (bootstrapLoad = null));
  return bootstrapLoad;
}

/** One function as it is deployed: its bundle, the digest Netlify names it by, and how it runs and is routed. */
export interface NetlifyFunction {
  name: string;
  bytes: Buffer;
  sha256: string;
  /** The `runtime` its upload names: a Node.js version, or `js` to leave it to Netlify. */
  runtime: string;
  /** Its entry in the deployment's `functions_config`. */
  config: NetlifyFunctionConfig;
}

export interface NetlifyRoute {
  pattern: string;
  literal?: string;
  expression?: string;
  /** Every method, as zip-it-and-ship-it writes a route with no `method` setting. */
  methods?: string[];
  prefer_static?: true;
}

export interface NetlifyFunctionConfig {
  display_name?: string;
  generator?: string;
  routes: NetlifyRoute[];
  excluded_routes?: NetlifyRoute[];
  build_data: { bootstrapVersion: string; runtimeAPIVersion: 2 };
  priority: 0;
}

/** Netlify's limits on a function's bundle: 50 MB zipped, 250 MB unzipped. */
export const NETLIFY_FUNCTION_ZIPPED = 50 * 1024 * 1024;
export const NETLIFY_FUNCTION_UNZIPPED = 250 * 1024 * 1024;
/** The most every bundle of one deployment may come to, held in memory until it is uploaded. */
export const NETLIFY_FUNCTIONS_ZIPPED = 200 * 1024 * 1024;

const ENTRY_POINT = '___netlify-entry-point.mjs';
const BOOTSTRAP = '___netlify-bootstrap.mjs';
const METADATA = '___netlify-metadata.json';
/** A function's name, as Netlify takes it: its module's file name without `.mjs` or `.js`. */
const FUNCTION_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** The settings of a function's config this publishes; any other would be dropped, and is refused. */
const CONFIG_KEYS = new Set(['name', 'generator', 'path', 'excludedPath', 'preferStatic', 'nodeVersion']);
/** The Node.js versions Netlify runs a v2 function on, and the one it takes when none is said (zip-it-and-ship-it's). */
const NODE_RUNTIMES = new Set([18, 20, 22, 24]);
const DEFAULT_NODE = 24;

const unsupported = (what: string) =>
  new HostingError('failed', `The website’s server build for Netlify ${what}, which the app cannot publish yet, so nothing was published.`);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Whether a part of a path needs a pattern, as URLPattern reads it (and zip-it-and-ship-it with it). */
const isExpression = (part: string) =>
  part.includes('*') || part.startsWith(':') || part.includes('{') || part.includes('[') || part.includes('(');

/**
 * A route for `path` as Netlify's packager writes one: the path itself when it has no pattern, or else the regular
 * expression URLPattern makes of it, with an optional trailing slash. Only the patterns SvelteKit's adapter writes
 * (`*`, `:name`, `:name?` as whole parts, between plain parts) are read; any other is refused.
 */
export function netlifyRoute(path: string): NetlifyRoute {
  if (!path.startsWith('/') || path.length > 1024) throw unsupported(`routes ${path.slice(0, 80)}`);
  const parts = path.split('/').slice(1);
  if (parts.every((p) => !isExpression(p))) return { pattern: path, literal: path };
  let source = '';
  for (const part of parts) {
    if (part === '*') source += '(?:\\/(.*))';
    else if (/^:[A-Za-z_]\w*\?$/.test(part)) source += '(?:\\/([^\\/]+?))?';
    else if (/^:[A-Za-z_]\w*$/.test(part)) source += '(?:\\/([^\\/]+?))';
    else if (/^[A-Za-z0-9._~-]+$/.test(part)) source += `\\/${part.replace(/\./g, '\\.')}`;
    else throw unsupported(`routes ${path.slice(0, 80)}`);
  }
  return { pattern: path, expression: `^${source}\\/?$` };
}

/** The `export const config` of a function's module, which must be plain JSON, as SvelteKit's adapter writes it. */
export function entryConfig(entry: string, source: string): Record<string, unknown> {
  let program: ReturnType<typeof import('acorn').parse>;
  try {
    program = acorn().parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch {
    throw unsupported(`has a function, ${entry}, that could not be read`);
  }
  for (const node of program.body) {
    if (node.type !== 'ExportNamedDeclaration' || node.declaration?.type !== 'VariableDeclaration') continue;
    for (const d of node.declaration.declarations) {
      if (d.id.type !== 'Identifier' || d.id.name !== 'config' || !d.init) continue;
      try {
        const config: unknown = JSON.parse(source.slice(d.init.start, d.init.end));
        if (isRecord(config)) return config;
      } catch {
        // Not plain JSON: said below.
      }
      throw unsupported(`has a function, ${entry}, whose settings are not plain JSON`);
    }
  }
  throw unsupported(`has a function, ${entry}, with no routes`);
}

const strings = (v: unknown): string[] | null => {
  const list = typeof v === 'string' ? [v] : Array.isArray(v) ? v : null;
  return list && list.every((s) => typeof s === 'string') ? [...new Set(list as string[])] : null;
};

/** The `runtime` a function's upload names, from its config's `nodeVersion`, as zip-it-and-ship-it chooses it. */
export function netlifyRuntime(nodeVersion: unknown): string {
  const major =
    typeof nodeVersion === 'number'
      ? Math.trunc(nodeVersion)
      : typeof nodeVersion === 'string'
        ? Number(/^(?:nodejs)?v?(\d+)/.exec(nodeVersion.trim())?.[1])
        : NaN;
  if (!Number.isFinite(major) || major < 18) return `nodejs${DEFAULT_NODE}.x`;
  // A newer Node.js than the packager knows is left to Netlify.
  return NODE_RUNTIMES.has(major) ? `nodejs${major}.x` : 'js';
}

/** A function's `functions_config` entry, and its runtime, from the config its module exports. */
export function functionSettings(
  entry: string,
  config: Record<string, unknown>,
  bootstrapVersion: string
): { config: NetlifyFunctionConfig; runtime: string } {
  const other = Object.keys(config).find((k) => !CONFIG_KEYS.has(k));
  if (other) throw unsupported(`gives a function, ${entry}, the setting ${other.slice(0, 40)}`);
  const paths = strings(config.path);
  const excluded = config.excludedPath === undefined ? [] : strings(config.excludedPath);
  if (!paths?.length) throw unsupported(`has a function, ${entry}, with no routes`);
  if (!excluded) throw unsupported(`has a function, ${entry}, whose excluded routes could not be read`);
  if (config.preferStatic !== undefined && typeof config.preferStatic !== 'boolean')
    throw unsupported(`has a function, ${entry}, whose settings could not be read`);
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.slice(0, 200) : undefined);
  const routes = paths.map((p) => ({
    ...netlifyRoute(p),
    methods: [],
    ...(config.preferStatic === true ? { prefer_static: true as const } : {})
  }));
  const display_name = text(config.name);
  const generator = text(config.generator);
  return {
    runtime: netlifyRuntime(config.nodeVersion),
    config: {
      ...(display_name ? { display_name } : {}),
      ...(generator ? { generator } : {}),
      routes,
      ...(excluded.length ? { excluded_routes: excluded.map(netlifyRoute) } : {}),
      build_data: { bootstrapVersion, runtimeAPIVersion: 2 },
      priority: 0
    }
  };
}

/** A header's name as HTTP takes one (never starting with #, which _headers reads as a comment), and a value with no line break. */
const HEADER_NAME_RE = /^[!$%&'*+.^_`|~0-9A-Za-z-][!#$%&'*+.^_`|~0-9A-Za-z-]{0,255}$/;
const lineSafe = (v: unknown): v is string => typeof v === 'string' && v.length <= 8192 && !/[\r\n\0]/.test(v);

/** The `_headers` rules of the Frameworks API's config.json, which Netlify reads only when it builds the site. */
export function frameworksHeaders(bytes: Buffer): string {
  let config: unknown;
  try {
    config = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw unsupported('has a config.json that could not be read');
  }
  if (!isRecord(config)) throw unsupported('has a config.json that could not be read');
  const other = Object.keys(config).find((k) => k !== 'headers');
  if (other) throw unsupported(`has Netlify settings for ${other.slice(0, 40)}`);
  const rules = config.headers ?? [];
  if (!Array.isArray(rules)) throw unsupported('has headers that could not be read');
  return rules
    .map((rule) => {
      if (!isRecord(rule) || !lineSafe(rule.for) || !rule.for.startsWith('/') || !isRecord(rule.values))
        throw unsupported('has headers that could not be read');
      const values = Object.entries(rule.values);
      if (values.some(([k, v]) => !HEADER_NAME_RE.test(k) || !lineSafe(v))) throw unsupported('has headers that could not be read');
      return `${rule.for}\n${values.map(([k, v]) => `  ${k}: ${v as string}`).join('\n')}\n`;
    })
    .join('');
}

/** Why a module of the server code stops the publish: it could not be parsed. */
const unreadableModule = (file: string) => unsupported(`has server code, ${file.slice(0, 80)}, that could not be read`);

/**
 * What a module of the server code loads, by the specifiers written as plain strings: its imports and re-exports, and
 * each `import()` of one (module-loads.ts). An `import()` of a computed specifier cannot be followed, and is left to run.
 */
export function moduleLoads(file: string, source: string): ModuleLoad[] {
  const loads = scanModuleLoads(source);
  if (!loads) throw unreadableModule(file);
  return loads;
}

/**
 * Reads what a module of the server code loads, from its bytes as the build holds them (which it must leave as they
 * are: they are zipped after), or null when it cannot be parsed. Rejects when `signal` aborts.
 */
export type ModuleScanner = (bytes: Buffer, signal: AbortSignal | undefined) => Promise<ModuleLoad[] | null>;

/** Each module read here, in the main process: tests, and anything else with no task threads. */
export const scanHere: ModuleScanner = async (bytes) => scanModuleLoads(bytes.toString('utf8'));

/**
 * The largest module a task thread reads. A thread's heap is fixed (128 MB), and what Acorn holds for a module's bytes
 * has no bound but the module's own shape: a string of escapes, a run of imports or a table of values each take tens
 * of times their bytes. A module of up to 3 MB, its statements held to a number of nodes (thread-tasks/module-loads.ts),
 * stays well within it whatever it holds; a larger one is read here, as it always was, never by running a thread out
 * of memory, which can take the whole app down.
 */
export const THREAD_SCAN_MAX = 3 * 1024 * 1024;

/** The most memory reading one module takes in a task thread: its copy, the copy decoded, and what Acorn holds. */
export const scanBytes = (size: number): number => 56 * 1024 * 1024 + 3 * size;

/**
 * Each module read in a task thread of `run`'s pool (thread-client.ts), one at a time, so the main process's event
 * loop never parses a bundled server chunk (#4287): only a copy of the module goes to the thread, never the build's
 * own bytes. A module larger than a thread reads (THREAD_SCAN_MAX), or with a statement of more nodes than a thread's
 * memory allows (a data table of hundreds of thousands of values), is read here, as it always was, so a build that
 * publishes still does.
 */
export function threadModuleScanner(run: ThreadPool['run']): ModuleScanner {
  return async (bytes, signal) => {
    let output: ModuleScan = { tooLarge: true };
    if (bytes.length <= THREAD_SCAN_MAX)
      try {
        output = await run<typeof import('../thread-tasks/module-loads').default>('module-loads', {
          bytes: scanBytes(bytes.length),
          signal,
          prepare: () => {
            // A plain Uint8Array's slice copies (a Buffer's would share the build's memory, and moving it would empty it).
            const source = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();
            return { value: { source }, transfer: [source] };
          }
        });
      } catch (e) {
        if (!(e instanceof ThreadTaskError) || e.code !== 'too-large') throw e;
      }
    if ('tooLarge' in output) {
      signal?.throwIfAborted();
      return scanHere(bytes, signal);
    }
    return 'loads' in output ? output.loads : null;
  };
}

/**
 * Where a relative specifier of `file` leads in the bundle, by Node.js's own resolution, or null when it leads out of it
 * or Node.js would refuse it. It is resolved from two roots: a path that climbs out and back in by a folder's name lands
 * apart from one of them.
 */
function bundlePath(file: string, spec: string): string | null {
  const at = (root: string): string | null => {
    try {
      const url = new URL(spec, new URL(file.split('/').map(encodeURIComponent).join('/'), root));
      if (!url.href.startsWith(root)) return null;
      const path = url.pathname.slice(new URL(root).pathname.length);
      // Node.js refuses a path it resolves to with an encoded slash or backslash in it.
      if (/%2f|%5c/i.test(path)) return null;
      return decodeURIComponent(path)
        .replace(/\/{2,}/g, '/')
        .replace(/^\//, '');
    } catch {
      return null;
    }
  };
  const one = at('file:///bundle/');
  return one !== null && one === at('file:///other/root/') ? one : null;
}

/**
 * The first import of the server code, from each function's module through every module it loads, that has nowhere to
 * land in the bundle as Lambda's Node.js runs it: a file the bundle does not have (by its imports, re-exports and
 * `import()`s of plain strings), or a package (anything but Node.js's own modules and `data:` URLs, as the bundle holds
 * no `node_modules`) that a module imports as it starts. Said as the publish's stop, before anything is sent: on
 * Netlify, a module that cannot start fails every address its function answers (HTTP 502). A package loaded later,
 * by `import()`, is left alone: bundled server code still names one only when the project does not have it, and then
 * it fails, or is done without, just as it is in the preview. Only modules (`.js`, `.mjs`) are read; any other file
 * loaded (JSON, WebAssembly) need only be there. What CommonJS code requires is not seen.
 */
export async function unloadable(
  entries: string[],
  modules: Map<string, Buffer>,
  opts: { stopped(): void; scan: ModuleScanner; signal?: AbortSignal }
): Promise<HostingError | null> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.m?js$/.test(file)) continue;
    opts.stopped();
    const loads = await opts.scan(modules.get(file)!, opts.signal);
    opts.stopped();
    if (!loads) throw unreadableModule(file);
    for (const { spec, dynamic } of loads) {
      const shown = `${spec.slice(0, 120)} (in ${file.slice(0, 120)})`;
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const target = bundlePath(file, spec);
        if (target === null || !modules.has(target))
          return new HostingError(
            'failed',
            `The website’s server code for Netlify imports ${shown}, a file its build does not have, so it would fail on Netlify and nothing was published. Publish again.`
          );
        queue.push(target);
      } else if (isBuiltin(spec) || /^data:/i.test(spec)) {
        continue;
      } else if (spec.startsWith('/') || spec.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(spec)) {
        return new HostingError(
          'failed',
          `The website’s server code for Netlify imports ${shown}, which is nowhere in what is sent to Netlify, so it would fail there and nothing was published.`
        );
      } else if (!dynamic) {
        return new HostingError(
          'failed',
          `The website’s server code for Netlify imports the package ${shown}, which its function does not hold, so it would fail on Netlify and nothing was published. The project’s vite.config.js must bundle its server code for Netlify, as a new project’s does.`
        );
      }
    }
  }
  return null;
}

/** A file of the deployment made here, from bytes in hand. */
const madeFile = (path: string, bytes: Buffer): DeployFile => ({
  path,
  size: bytes.length,
  sha1: createHash('sha1').update(bytes).digest('hex'),
  sha256: createHash('sha256').update(bytes).digest('hex'),
  read: async () => bytes
});

/**
 * What a full site's build deploys as at Netlify: the publish folder's files (with the Frameworks API's headers added
 * to `_headers`), and one zipped function for each server entry. Every file is read through its DeployFile, so one
 * changed since it was searched stops it; `stopped` is asked between reads and throws to call it off.
 */
export async function netlifyPayload(
  artifact: ServerBuildArtifact,
  opts: {
    bootstrap: NetlifyBootstrap;
    stopped(): void;
    /** Calls off reading the server code's modules, as `stopped` does between reads. */
    signal?: AbortSignal;
    /** How each module of the server code is read for what it loads: here, unless the app gives its task threads. */
    scanModule?: ModuleScanner;
  }
): Promise<{ files: DeployFile[]; functions: NetlifyFunction[] }> {
  const { assets, server, config } = artifact;
  // The publish folder's files, with the configuration's headers after any of its own.
  let files = [...assets.files];
  const unknownConfig = config.files.find((f) => f.path !== 'config.json');
  if (unknownConfig) throw unsupported(`has ${unknownConfig.path.slice(0, 80)} beside its config.json`);
  const frameworks = config.files[0];
  if (frameworks) {
    opts.stopped();
    const rules = frameworksHeaders(await frameworks.read());
    if (rules) {
      const own = files.find((f) => f.path === '_headers');
      opts.stopped();
      const before = own ? (await own.read()).toString('utf8') : '';
      const merged = Buffer.from(`${before}${before && !before.endsWith('\n') ? '\n' : ''}${rules}`, 'utf8');
      files = [...files.filter((f) => f !== own), madeFile('_headers', merged)];
    }
  }

  // Each function: its module's settings, then a bundle of every server file with Netlify's entry point and runtime.
  if (!server.entries.length) throw unsupported('has no functions');
  const reserved = server.files.find((f) => f.path.includes('___netlify-entry-point') || f.path === BOOTSTRAP || f.path === METADATA);
  if (reserved) throw unsupported(`has a file named ${reserved.path.slice(0, 80)}, a name Netlify keeps for itself`);
  const tooLarge = () =>
    new HostingError(
      'failed',
      `The website’s server code is more than ${NETLIFY_FUNCTION_UNZIPPED / 1024 / 1024} MB, more than a Netlify function can hold, so nothing was published.`
    );
  if (server.files.reduce((n, f) => n + f.size, opts.bootstrap.source.length) > NETLIFY_FUNCTION_UNZIPPED) throw tooLarge();
  const byPath = new Map(server.files.map((f) => [f.path, f]));
  const named = new Map<string, string>();
  const settings: Array<{ entry: string; name: string; runtime: string; config: NetlifyFunctionConfig }> = [];
  for (const entry of server.entries) {
    const file = byPath.get(entry);
    const name = entry
      .split('/')
      .pop()!
      .replace(/\.m?js$/, '');
    if (!file || !/\.m?js$/.test(entry) || entry.includes("'") || !FUNCTION_NAME_RE.test(name))
      throw unsupported(`has a function, ${entry.slice(0, 80)}, Netlify cannot name`);
    if (named.has(name.toLowerCase())) throw unsupported(`has two functions named ${name}`);
    named.set(name.toLowerCase(), entry);
    opts.stopped();
    settings.push({
      entry,
      name,
      ...functionSettings(entry, entryConfig(entry, (await file.read()).toString('utf8')), opts.bootstrap.version)
    });
  }
  const contents: Array<{ name: string; data: Buffer }> = [];
  for (const f of server.files) {
    opts.stopped();
    contents.push({ name: f.path, data: await f.read() });
  }
  // SvelteKit's .js files are ES modules: said where Node.js looks, unless the build says so itself. One that says
  // otherwise leaves them to be read as CommonJS, which Lambda's Node.js does without guessing.
  const manifest = contents.find((c) => c.name === 'package.json');
  if (!manifest) contents.push({ name: 'package.json', data: Buffer.from('{"type":"module"}\n') });
  else {
    let type: unknown;
    try {
      type = (JSON.parse(manifest.data.toString('utf8')) as Record<string, unknown>)?.type;
    } catch {
      type = null;
    }
    if (type !== 'module') throw unsupported('has a package.json that does not make its server code ES modules ("type": "module")');
  }
  // Every import lands in the bundle as it will be zipped, or Netlify would answer the functions' addresses with an error.
  const missing = await unloadable(
    settings.map((s) => s.entry),
    new Map(contents.map((c) => [c.name, c.data])),
    { stopped: opts.stopped, scan: opts.scanModule ?? scanHere, signal: opts.signal }
  );
  if (missing) throw missing;
  const metadata = Buffer.from(JSON.stringify({ bootstrap_version: opts.bootstrap.version, version: 1 }));
  const functions: NetlifyFunction[] = [];
  let zipped = 0;
  for (const s of settings) {
    const entryPoint = Buffer.from(
      `import * as bootstrap from './${BOOTSTRAP}';export const handler = bootstrap.getLambdaHandler('./${s.entry}')`
    );
    const entries = [
      ...contents,
      { name: ENTRY_POINT, data: entryPoint },
      { name: BOOTSTRAP, data: opts.bootstrap.source },
      { name: METADATA, data: metadata }
    ];
    if (entries.reduce((n, e) => n + e.data.length, 0) > NETLIFY_FUNCTION_UNZIPPED) throw tooLarge();
    const bytes = await zipEntries(entries, () => opts.stopped());
    if (bytes.length > NETLIFY_FUNCTION_ZIPPED)
      throw new HostingError(
        'failed',
        `The website’s server code zips to more than ${NETLIFY_FUNCTION_ZIPPED / 1024 / 1024} MB, more than a Netlify function can hold, so nothing was published.`
      );
    zipped += bytes.length;
    if (zipped > NETLIFY_FUNCTIONS_ZIPPED)
      throw new HostingError(
        'failed',
        `The website’s functions zip to more than ${NETLIFY_FUNCTIONS_ZIPPED / 1024 / 1024} MB between them, more than can be published from the app, so nothing was published.`
      );
    functions.push({ name: s.name, bytes, sha256: createHash('sha256').update(bytes).digest('hex'), runtime: s.runtime, config: s.config });
  }
  return { files, functions };
}
