/**
 * Full sites on Cloudflare (#2529): a Worker with static assets, as SvelteKit's adapter-cloudflare builds one and
 * `wrangler deploy` publishes it. The Cloudflare adapter (cloudflare.ts) lists and makes Workers through this module,
 * deploys a full site's build to one, and reads and sets its secrets, the variables the site's endpoints read.
 *
 * The build it takes (provider.ts, ServerBuildArtifact) is adapter-cloudflare's `.svelte-kit/cloudflare/`: its assets
 * are `client/` (prerendered pages and client files, with `_headers` and `.assetsignore` at the top), its server code
 * is `worker/` (the entry module `index.js` and the modules it imports, already bundled), and its configuration is the
 * `wrangler.json` the build writes beside them (named by its path from the config part's folder, which may be the
 * project's own), which says the compatibility date, its flags and the assets binding.
 * Without a `wrangler.json`, a fixed date and the `ASSETS` binding stand in.
 *
 * A full site goes up as wrangler sends it:
 *
 * 1. nothing leaves the computer until the build is read and checked: each asset is named by its key (the same BLAKE3
 *    key a Pages project uses), and the server code is searched for a Node.js module Workers cannot run, which fails
 *    the publish naming the endpoint that uses it rather than leaving a live site that answers with an error;
 * 2. the account's workers.dev subdomain and the Worker's own route are read, and nothing changed yet;
 * 3. an upload session is opened with the whole manifest of addresses and keys, and Cloudflare answers with the keys
 *    it is missing in buckets, each sent in one request; the last one's answer (or the session's, when nothing is
 *    missing) is the token the deployment names its assets by, so an unchanged file is never sent again and a file
 *    gone from the site is gone from the new version;
 * 4. the Worker's modules are sent with that token, the `nodejs_compat` flag and the compatibility date, in one
 *    request that makes the new version and deploys it at once: there is never a version uploaded and left undeployed;
 * 5. its deployments are followed until the new version takes all the traffic, and only then is its address chosen:
 *    a Worker with a custom domain of its own (cloudflare-worker-domains.ts, #2647) is served there, with workers.dev
 *    left as the author has it; one without, at workers.dev, turned on if it was off. A publish that fails or is
 *    called off never opens an address the author had closed.
 *
 * The Worker's secrets are kept across a deployment (`keep_bindings`), and set one at a time with Cloudflare's own
 * secrets API, which deploys the live version again with the new value: a failed or cancelled deployment leaves the
 * live version and its secrets as they were. A secret's value goes only into the body of the request that sets it,
 * never into a message.
 *
 * A failure or a cancellation before step 4 is definite (an upload session with no deployment puts nothing live). From
 * the moment the deployment is sent, one that is cut off may be live, and is said to be unknown.
 */
import { posix } from 'node:path';
import { HOSTING_CANCELLED, WORKER_NAME_RE, workerName, type HostingAccount, type HostingSite } from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import {
  HostingError,
  type AdapterLiveDeployment,
  type DeployFile,
  type DeployOutcome,
  type EnvTarget,
  type ServerBuildArtifact,
  type ServerDeployRequest
} from './provider';
import { byLength, firstServing, hostName, type HttpsProbe } from './production-address';
import { DeployListError } from './publish';
import { cloudflareWorkerDomains, type WorkerDomain } from './cloudflare-worker-domains';
import { isWorkerGate, WORKER_SITE_MODULE } from '../password-gate-worker';
import { ThreadTaskError, type ThreadPool } from '../thread-pool';
import { scanModuleLoads, type ModuleLoad } from './module-loads';
import { scanHere, threadModuleScanner, type ModuleScanner } from './netlify-build';
import { firstOwnImport, ownImport } from './worker-source-maps';
import {
  assetKeyer,
  busy,
  bytesOf,
  CLOUDFLARE_MAX_ASSET,
  CloudflareRefused,
  CloudflareUnreachable,
  contentTypeOf,
  deniedHere,
  DEPLOY_WAIT_MS,
  extensionOf,
  hostingErrorOf,
  isObject,
  NEEDS_WORKERS,
  POLL_MS,
  REQUEST_MS,
  siteUrl,
  SKIPPED_RE,
  Stopped,
  targetCheckError,
  tokenRefusedError,
  permissionError,
  tokenRefused,
  UPLOAD_MS,
  uploadMs,
  type CloudflareClient
} from './cloudflare-api';

/** An account's workers.dev subdomain: one label of the address too. */
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** The compatibility date a Worker gets when its build does not say one (the starter's adapter writes its own). */
export const DEFAULT_COMPATIBILITY_DATE = '2026-11-01';
/** What every full site runs with: Node.js's APIs, as far as Workers provide them (it takes in `nodejs_als`). */
export const WORKER_FLAG = 'nodejs_compat';
const SUBSUMED_FLAGS = new Set(['nodejs_als', 'no_nodejs_compat']);

/**
 * Node.js modules Workers do not run, even with `nodejs_compat`: there only as stubs that load and throw once called
 * (Cloudflare's "non-functional stub modules"), which would leave the live site answering with an error. Only the
 * site's own code importing one is refused (unavailableModule): a library may import one as it loads and never call
 * it. Nor are the stubs refused that the site's own code may well import for a part Workers do run (`tty`,
 * `readline`, `http2`, `domain`, `dgram`).
 */
export const UNAVAILABLE_NODE_MODULES: ReadonlySet<string> = new Set([
  'child_process',
  'cluster',
  'inspector',
  'repl',
  'sqlite',
  'trace_events',
  'v8',
  'vm',
  'wasi',
  'worker_threads'
]);

/** Each kind of module a Worker is sent, by extension, as wrangler's default rules type them; anything else stays home. */
const MODULE_TYPES: Record<string, string> = {
  js: 'application/javascript+module',
  mjs: 'application/javascript+module',
  wasm: 'application/wasm',
  txt: 'text/plain',
  html: 'text/plain',
  sql: 'text/plain',
  bin: 'application/octet-stream'
};
const ESM = 'application/javascript+module';

/** Files at the top of the assets never served: what Pages would run as server code, which a Worker serves as a file. */
const NEVER_SERVED = new Set(['_worker.js', '_routes.json', '.assetsignore']);
/** The rule files at the top of the assets, sent as text in the assets' settings rather than served. */
const RULE_FILES = ['_headers', '_redirects'] as const;

/** Cloudflare's codes: a script that is not there, a module it cannot find, and a latest version never deployed. */
const SCRIPT_MISSING = 10007;
const MISSING_MODULE = 10021;
const UNDEPLOYED_CODES = new Set([10214, 10215]);

const MAY_BE_LIVE = 'Publishing stopped after Cloudflare was sent the new version of the Worker, so it may be live.';
const NO_SUBDOMAIN =
  'This Cloudflare account has no workers.dev subdomain yet, so a Worker in it has no address. Open Workers & Pages in the Cloudflare dashboard to choose one, then publish again.';

/** The placeholder a new Worker runs until a site is first published to it: it says so, and keeps nothing. */
const PLACEHOLDER = 'placeholder.js';
const PLACEHOLDER_CODE = `export default {
\tfetch() {
\t\treturn new Response('This site has not been published yet.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
\t}
};
`;

/** A Worker as Cloudflare lists it. */
export interface WorkerScript {
  name: string;
}

/** A Worker's name, and the one made of a name typed: shared with the editor, which shows it before it is made. */
export { WORKER_NAME_RE, workerName };

/** What a file served from a Worker's assets is served as: text says it is UTF-8, as wrangler sends it. */
const assetType = (path: string): string => {
  const t = contentTypeOf(path);
  return t.startsWith('text/') ? `${t}; charset=utf-8` : t;
};

/** A glob of an ignore rule as a regular expression's source: `*`, `**`, `?` and `[...]` as git reads them. */
function globSource(glob: string): string {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if (c === '[' && glob.indexOf(']', i + 2) > i) {
      const close = glob.indexOf(']', i + 2);
      let body = glob.slice(i + 1, close);
      const negated = body.startsWith('!') || body.startsWith('^');
      if (negated) body = body.slice(1);
      // As git's wildmatch has it, a range out of order holds nothing, and a class never matches the slash between folders.
      let cls = '';
      const esc = (ch: string) => ch.replace(/[\\\]^-]/g, '\\$&');
      for (let j = 0; j < body.length; j++) {
        if (body[j + 1] === '-' && j + 2 < body.length) {
          if (body[j] <= body[j + 2]) cls += `${esc(body[j])}-${esc(body[j + 2])}`;
          j += 2;
        } else cls += esc(body[j]);
      }
      re += `(?!/)[${negated ? '^' : ''}${cls}]`;
      i = close;
    } else if (c === '\\' && i + 1 < glob.length) re += glob[++i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return re;
}

/**
 * Whether a path of the assets is left out by an `.assetsignore` of `text`, read as wrangler reads one (a .gitignore's
 * rules): a name alone matches at any depth, one with a slash from the top; `*`, `**`, `?` and `[...]` as globs; a
 * trailing slash matches only a folder, a leading `!` takes a path back in, and a file in a folder left out stays out.
 */
export function assetsIgnore(text: string): (path: string) => boolean {
  const rules: { re: RegExp; keep: boolean; folder: boolean }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    const keep = line.startsWith('!');
    if (keep) line = line.slice(1);
    if (line.startsWith('\\')) line = line.slice(1);
    const folder = line.endsWith('/');
    if (folder) line = line.replace(/\/+$/, '');
    const anchored = line.includes('/');
    line = line.replace(/^\/+/, '');
    if (!line) continue;
    const at = anchored ? '^' : '^(?:.*/)?';
    let re: RegExp;
    try {
      re = new RegExp(`${at}${globSource(line)}$`);
    } catch {
      // A class Git would not read either (a range out of order): the rule is taken as written, every character itself.
      re = new RegExp(`${at}${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    }
    rules.push({ re, keep, folder });
  }
  /** The last rule matching `path` (a folder's, when `isFolder`) decides. */
  const matched = (path: string, isFolder: boolean) => {
    let ignored = false;
    for (const r of rules) if ((isFolder || !r.folder) && r.re.test(path)) ignored = !r.keep;
    return ignored;
  };
  return (path) => {
    const parts = path.split('/');
    // A folder left out leaves out all it holds: no rule takes a file back in below it.
    for (let i = 1; i < parts.length; i++) if (matched(parts.slice(0, i).join('/'), true)) return true;
    return matched(path, false);
  };
}

/** The modules a Worker's code imports: the Worker's own (resolved to their paths) and the rest by name. */
export interface ImportGraph {
  internal: Map<string, Set<string>>;
  external: Map<string, Set<string>>;
}

/**
 * The import graph of a Worker's modules, from what each loads (module-loads.ts scanModule: its imports and re-exports,
 * and each dynamic import of a fixed name), each module's own resolved to its path. One that cannot be read (null)
 * imports nothing.
 */
export function graphOf(modules: readonly { path: string; loads: readonly ModuleLoad[] | null }[]): ImportGraph {
  const paths = new Set(modules.map((m) => m.path));
  const internal = new Map<string, Set<string>>();
  const external = new Map<string, Set<string>>();
  for (const m of modules) {
    const mine = new Set<string>();
    const theirs = new Set<string>();
    internal.set(m.path, mine);
    external.set(m.path, theirs);
    for (const { spec } of m.loads ?? []) {
      if (!spec) continue;
      if (!spec.startsWith('.') && !spec.startsWith('/')) {
        theirs.add(spec);
        continue;
      }
      const at = posix.normalize(spec.startsWith('/') ? spec.slice(1) : posix.join(posix.dirname(m.path), spec));
      const found = [at, `${at}.js`, `${at}.mjs`].find((p) => paths.has(p));
      if (found) mine.add(found);
    }
  }
  return { internal, external };
}

/** What each of `modules` imports, statically, by re-export or by a dynamic import of a fixed name, each read here. */
export const importGraph = (modules: readonly { path: string; text: string }[]): ImportGraph =>
  graphOf(modules.map((m) => ({ path: m.path, loads: scanModuleLoads(m.text) })));

/** What part of the site a module of SvelteKit's server build is, as the author knows it, or null for a shared chunk. */
export function serverPartOf(path: string): string | null {
  if (/(?:^|\/)entries\/hooks\.server(?:\.(?:ts|js))?\.js$/.test(path)) return 'the site’s server hooks';
  const m = path.match(/(?:^|\/)entries\/(endpoints|pages)\/(?:(.*)\/)?_(server|page\.server|layout\.server)(?:\.(?:ts|js))?\.js$/);
  if (!m) return null;
  const route = `/${(m[2] ?? '')
    .split('/')
    .filter((s) => s && !/^\(.*\)$/.test(s))
    .join('/')}`;
  return m[1] === 'endpoints' ? `the endpoint ${route}` : `the page ${route}`;
}

/** The parts of the site (endpoints, pages, hooks) whose code reaches `module`, as the author knows them. */
function partsReaching(graph: ImportGraph, module: string): string[] {
  const parts: string[] = [];
  for (const entry of graph.internal.keys()) {
    const part = serverPartOf(entry);
    if (!part) continue;
    const seen = new Set([entry]);
    const queue = [entry];
    while (queue.length) {
      const at = queue.shift()!;
      if (at === module) {
        parts.push(part);
        break;
      }
      for (const next of graph.internal.get(at) ?? []) if (!seen.has(next)) seen.add(next) && queue.push(next);
    }
  }
  return [...new Set(parts)].sort();
}

/** Why the server code cannot run on Workers: `specifier`, imported by `importer`, named with the parts of the site that use it. */
function unavailableMessage(graph: ImportGraph, specifier: string, importer: string): string {
  const parts = partsReaching(graph, importer);
  const named = parts.length > 3 ? [...parts.slice(0, 3), `${parts.length - 3} more`] : parts;
  const who = named.length ? named.join(named.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ', and $1') : 'The site’s server code';
  return `${who.charAt(0).toUpperCase()}${who.slice(1)} cannot run on Cloudflare Workers, which do not provide ${specifier} (imported in ${importer}). Change the code not to use ${specifier}, or publish the site to a host that runs Node.js.`;
}

export { ownImport };

/**
 * The first Node.js module the site's own code (`own`) imports that Workers do not run, told as the author is told it,
 * or null.
 */
export function unavailableModule(graph: ImportGraph, own: (path: string, specifier: string) => boolean = () => true): string | null {
  for (const { importer, specifiers } of unavailableImports(graph))
    for (const spec of specifiers) if (own(importer, spec)) return unavailableMessage(graph, spec, importer);
  return null;
}

/**
 * Each module that imports a Node.js module Workers do not run, by its path in order, with those it imports in the order
 * it imports them: what unavailableModule asks the site's own code of, one after another.
 */
function unavailableImports(graph: ImportGraph): { importer: string; specifiers: string[] }[] {
  const out: { importer: string; specifiers: string[] }[] = [];
  for (const [importer, specs] of [...graph.external].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const specifiers = [...specs].filter((spec) => {
      const name = spec.replace(/^node:/, '').split('/')[0];
      return UNAVAILABLE_NODE_MODULES.has(name) && (spec.startsWith('node:') || !spec.includes(':'));
    });
    if (specifiers.length) out.push({ importer, specifiers });
  }
  return out;
}

/**
 * unavailableModule, with each module's source map (`maps`, its bytes, or null for none) read for whose code imports
 * what on a task thread of `run`'s pool (#4286), one module at a time; here when there is no pool, the map is larger
 * than a thread reads (THREAD_MAP_MAX), or the pool would not take it or failed it. Each map is read once.
 */
async function unavailableModuleOf(
  graph: ImportGraph,
  maps: ReadonlyMap<string, Buffer | null>,
  run: ThreadPool['run'] | undefined,
  signal: AbortSignal
): Promise<string | null> {
  for (const { importer, specifiers } of unavailableImports(graph)) {
    if (signal.aborted) throw new Stopped();
    const map = maps.get(importer) ?? null;
    let own: string | null | undefined;
    // A module with no map is the site's, with nothing to read.
    const named = specifiers.reduce((n, spec) => n + spec.length, 0);
    if (run && map?.length && map.length <= THREAD_MAP_MAX && named <= THREAD_SPECIFIERS_MAX)
      try {
        own = await run<typeof import('../thread-tasks/worker-own-import').default>('worker-own-import', {
          bytes: mapBytes(map.length, named),
          signal,
          prepare: () => {
            // A plain Uint8Array's slice copies (a Buffer's would share the build's memory, and moving it would empty it).
            const copy = new Uint8Array(map.buffer, map.byteOffset, map.byteLength).slice();
            return { value: { map: copy, specifiers }, transfer: [copy] };
          }
        });
      } catch (e) {
        if (signal.aborted) throw new Stopped();
        if (!(e instanceof ThreadTaskError) || e.code === 'stopped') throw e;
      }
    if (own === undefined) own = firstOwnImport(map ? map.toString('utf8') : null, specifiers);
    if (own !== null) return unavailableMessage(graph, own, importer);
  }
  return null;
}

/**
 * The largest source map a task thread reads. Its heap is fixed (128 MB), and a map's JSON can hold millions of small
 * values, each taking tens of bytes once parsed: a map of 4 MB that is nothing but nested arrays takes some 120 MB of
 * heap to parse, and can run a thread out of it, while one of 1 MB takes under 40 MB whatever it holds. A larger one is
 * read here, as it always was, never by running a thread out of memory, which can take the whole app down.
 */
export const THREAD_MAP_MAX = 1024 * 1024;

/** The most characters of specifiers a thread is asked about with a map: a module's own are far fewer; more, and it is read here. */
export const THREAD_SPECIFIERS_MAX = 64 * 1024;

/**
 * The most memory reading one source map of `size` bytes about `named` characters of specifiers takes in a task thread:
 * its copy, the copy decoded, what parsing it holds (up to some 40 times its bytes), and the specifiers' patterns.
 */
export const mapBytes = (size: number, named: number): number => 16 * 1024 * 1024 + 40 * size + 8 * named;

/**
 * A Worker's modules read for what they load (ModuleScanner), on a task thread of `run`'s pool (netlify-build.ts
 * threadModuleScanner, #4286), or here when there is no pool, or the pool would not take one or failed it.
 */
function workerModuleScanner(run: ThreadPool['run'] | undefined): ModuleScanner {
  if (!run) return scanHere;
  const scan = threadModuleScanner(run);
  return async (bytes, signal) => {
    try {
      return await scan(bytes, signal);
    } catch (e) {
      if (signal?.aborted) throw new Stopped();
      if (!(e instanceof ThreadTaskError) || e.code === 'stopped') throw e;
      return scanHere(bytes, signal);
    }
  };
}

/** Cloudflare's refusal of a module it cannot find (`No such module "x". imported from "y"`), told as the author is told it, or null. */
export function missingModuleMessage(graph: ImportGraph, said: string): string | null {
  const m = said.match(/No such module "([^"]+)"\.?\s*imported from "([^"]+)"/);
  if (!m) return null;
  // Only names the Worker's own code holds: anything else Cloudflare says is not repeated.
  const importer = m[2].replace(/^\.?\/+/, '');
  if (!graph.internal.has(importer) || ![...(graph.external.get(importer) ?? [])].includes(m[1])) return null;
  return unavailableMessage(graph, m[1], importer);
}

/** A version's ID as Cloudflare names it in a deployment: a UUID, which a script's upload says without hyphens. */
function versionIdOf(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const hex = v.toLowerCase().replace(/-/g, '');
  if (!/^[0-9a-f]{32}$/.test(hex)) return null;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Every deployment Cloudflare lists, newest first, by the name liveDeployment gives each (its ID, else the version taking
 * all its traffic), with each version's share; null when the reply can't be read, or a deployment in it has no name or time.
 */
function deploymentsOf(result: unknown): { id: string; at: number; versions: { id: string; percentage: number }[] }[] | null {
  const list = Array.isArray(result) ? result : isObject(result) && Array.isArray(result.deployments) ? result.deployments : null;
  if (!list) return null;
  const read = list.map((d) => {
    if (!isObject(d)) return null;
    const at = typeof d.created_on === 'string' ? Date.parse(d.created_on) : NaN;
    const versions = (Array.isArray(d.versions) ? d.versions : []).filter(isObject).flatMap((v) => {
      const id = versionIdOf(v.version_id);
      return id && typeof v.percentage === 'number' ? [{ id, percentage: v.percentage }] : [];
    });
    const id =
      typeof d.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(d.id) ? d.id : (versions.find((v) => v.percentage === 100)?.id ?? null);
    return id && Number.isFinite(at) ? { id, at, versions } : null;
  });
  if (read.some((d) => !d)) return null;
  return (read as NonNullable<(typeof read)[number]>[]).sort((a, b) => b.at - a.at);
}

/** The deployment taking the Worker's traffic now: the newest Cloudflare lists, with each version's share. */
function latestDeployment(
  result: unknown
): { id: string | null; createdOn: string | null; versions: { id: string; percentage: number }[] } | null {
  const list = Array.isArray(result) ? result : isObject(result) && Array.isArray(result.deployments) ? result.deployments : null;
  if (!list) return null;
  const deployments = list.filter(isObject);
  if (!deployments.length) return null;
  const when = (d: Record<string, unknown>) =>
    typeof d.created_on === 'string' && Number.isFinite(Date.parse(d.created_on)) ? Date.parse(d.created_on) : -Infinity;
  const latest = deployments.reduce((a, b) => (when(b) > when(a) ? b : a));
  const versions = (Array.isArray(latest.versions) ? latest.versions : []).filter(isObject).flatMap((v) => {
    const id = versionIdOf(v.version_id);
    return id && typeof v.percentage === 'number' ? [{ id, percentage: v.percentage }] : [];
  });
  return {
    id: typeof latest.id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(latest.id) ? latest.id : null,
    createdOn: when(latest) > -Infinity ? new Date(when(latest)).toISOString() : null,
    versions
  };
}

const jwtOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 8192 && !/\s/.test(v);

/** What the Worker's build says of how it runs: read from its wrangler.json, with defaults where it says nothing. */
interface WorkerSettings {
  compatibilityDate: string;
  flags: string[];
  binding: string;
  assetConfig: Record<string, unknown>;
}

const HTML_HANDLING = new Set(['auto-trailing-slash', 'force-trailing-slash', 'drop-trailing-slash', 'none']);
const NOT_FOUND_HANDLING = new Set(['single-page-application', '404-page', 'none']);

async function settingsOf(artifact: ServerBuildArtifact, today: number): Promise<WorkerSettings> {
  // The one beside the Worker's modules when there are several: wrangler's deploy pointer names a wrangler.json too.
  const full = (dir: string, path: string) => [dir, path].filter(Boolean).join('/');
  const candidates = artifact.config.files.filter((f) => posix.basename(f.path) === 'wrangler.json');
  const file = candidates.find((f) => full(artifact.config.dir, f.path) === full(artifact.server.dir, 'wrangler.json')) ?? candidates[0];
  let config: Record<string, unknown> = {};
  if (file) {
    try {
      const parsed: unknown = JSON.parse((await bytesOf(file)).toString('utf8'));
      if (!isObject(parsed)) throw new Error('not an object');
      config = parsed;
    } catch (e) {
      if (e instanceof DeployListError) throw e;
      throw new DeployListError('The Worker’s settings in the build (wrangler.json) could not be read, so nothing was published.');
    }
  }
  const date =
    typeof config.compatibility_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(config.compatibility_date)
      ? config.compatibility_date
      : null;
  // A date Cloudflare has not reached yet is refused: a build from a computer whose clock runs ahead gets the default.
  const at = date ? Date.parse(`${date}T00:00:00Z`) : NaN;
  const compatibilityDate = date && Number.isFinite(at) && at <= today ? date : DEFAULT_COMPATIBILITY_DATE;
  const given = Array.isArray(config.compatibility_flags)
    ? config.compatibility_flags.filter((f): f is string => typeof f === 'string' && /^[a-z0-9_]{1,64}$/.test(f))
    : [];
  const flags = [...new Set([...given.filter((f) => !SUBSUMED_FLAGS.has(f)), WORKER_FLAG])];
  const assets = isObject(config.assets) ? config.assets : {};
  const binding = typeof assets.binding === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(assets.binding) ? assets.binding : 'ASSETS';
  const assetConfig: Record<string, unknown> = {};
  if (typeof assets.html_handling === 'string' && HTML_HANDLING.has(assets.html_handling)) assetConfig.html_handling = assets.html_handling;
  if (typeof assets.not_found_handling === 'string' && NOT_FOUND_HANDLING.has(assets.not_found_handling))
    assetConfig.not_found_handling = assets.not_found_handling;
  const first = assets.run_worker_first;
  if (typeof first === 'boolean') assetConfig.run_worker_first = first;
  else if (Array.isArray(first) && first.length <= 100 && first.every((r) => typeof r === 'string' && r.length > 0 && r.length <= 1000))
    assetConfig.run_worker_first = first;
  return { compatibilityDate, flags, binding, assetConfig };
}

/** `probe`: whether a custom domain answers over HTTPS, which is all Cloudflare's API cannot say of one. */
export function cloudflareWorkers(api: CloudflareClient, probe: HttpsProbe, threads?: ThreadPool['run']) {
  const { call, retried, accountPath, sleep, now } = api;
  // Each asset's key, and the server code's modules and source maps, read on the task threads when there are some (#4286).
  const keyOf = assetKeyer(threads);
  const scanModule = workerModuleScanner(threads);

  const scriptPath = (accountId: string, name: string) => {
    if (!WORKER_NAME_RE.test(name)) throw new HostingError('not-found', 'That is not a Cloudflare Worker.');
    return `${accountPath(accountId)}/workers/scripts/${name}`;
  };
  const goneMessage = (name: string) =>
    `Cloudflare has no Worker named ${name} in this account. It may have been deleted: choose or create another, then publish again.`;
  const domains = cloudflareWorkerDomains(
    api,
    probe,
    (target) => {
      scriptPath(target.accountId, target.siteId);
      return target.siteId;
    },
    goneMessage
  );

  /** Each account's Workers, where `asked`, or null where the token may not use them (or was not asked). */
  async function scriptsByAccount(
    token: string,
    list: readonly HostingAccount[],
    asked: readonly boolean[],
    signal: AbortSignal | undefined
  ): Promise<(WorkerScript[] | null)[]> {
    const out: (WorkerScript[] | null)[] = new Array(list.length).fill(null);
    const todo = list.map((_, i) => i).filter((i) => asked[i]);
    let next = 0;
    let failure: unknown = null;
    const worker = async () => {
      while (next < todo.length && failure === null) {
        const i = todo[next++];
        try {
          const { result } = await retried<unknown>(`${accountPath(list[i].id)}/workers/scripts`, { auth: token, signal });
          if (!Array.isArray(result)) throw new HostingError('failed', 'Cloudflare’s list of Workers could not be read. Try again.');
          const names = new Set<string>();
          for (const s of result) if (isObject(s) && typeof s.id === 'string' && WORKER_NAME_RE.test(s.id)) names.add(s.id);
          out[i] = [...names].sort().map((name) => ({ name }));
        } catch (e) {
          // An account the token has no Workers permission for is one it cannot publish a full site to.
          if (deniedHere(e)) out[i] = null;
          else failure ??= e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, todo.length) }, worker));
    if (failure !== null)
      throw hostingErrorOf(failure, 'read Cloudflare Workers', 'Cloudflare could not find the token’s accounts. Try again.', NEEDS_WORKERS);
    return out;
  }

  /** The account's workers.dev subdomain, or null when it has none or it cannot be read: only the form's preview of an address uses it. */
  async function accountSubdomain(token: string, accountId: string, signal?: AbortSignal): Promise<string | null> {
    try {
      const sub = (await retried<unknown>(`${accountPath(accountId)}/workers/subdomain`, { auth: token, signal })).result;
      const label = isObject(sub) ? sub.subdomain : null;
      return typeof label === 'string' && SUBDOMAIN_RE.test(label) ? label : null;
    } catch {
      return null;
    }
  }

  const siteOf = (accountId: string, s: WorkerScript): HostingSite => ({ id: s.name, name: s.name, accountId, kind: 'worker', url: null });

  /**
   * Make a Worker named after `raw`: one that is not there yet (Cloudflare's upload would replace one that is), running
   * a placeholder that says the site is not published, so its secrets can be set before the first publish. Its
   * workers.dev address is turned on by that publish.
   */
  async function createWorker(token: string, accountId: string, raw: string | undefined, signal?: AbortSignal): Promise<HostingSite> {
    const name = workerName(raw ?? '');
    if (!name) throw new HostingError('invalid', 'Give the Cloudflare Worker a name with letters or numbers in it.');
    const base = `${accountPath(accountId)}/workers/scripts`;
    const accountGone = 'That Cloudflare account was not found. Choose another.';
    let listed: unknown;
    try {
      listed = (await retried<unknown>(base, { auth: token, signal })).result;
    } catch (e) {
      throw hostingErrorOf(e, 'create Cloudflare Workers', accountGone, NEEDS_WORKERS);
    }
    if (!Array.isArray(listed)) throw new HostingError('failed', 'Cloudflare’s list of Workers could not be read. Try again.');
    if (listed.some((s) => isObject(s) && s.id === name))
      throw new HostingError(
        'invalid',
        `This Cloudflare account already has a Worker named ${name}. Choose it from the list, or give the new Worker another name.`
      );
    const form = new FormData();
    form.set('metadata', JSON.stringify({ main_module: PLACEHOLDER, compatibility_date: DEFAULT_COMPATIBILITY_DATE, bindings: [] }));
    form.set(PLACEHOLDER, new Blob([PLACEHOLDER_CODE], { type: ESM }), PLACEHOLDER);
    try {
      // Made once: one that got no answer may have been made, and the author is told to look before making it again.
      await call<unknown>(`${base}/${name}`, { auth: token, method: 'PUT', body: form, signal, timeoutMs: UPLOAD_MS });
    } catch (e) {
      if (e instanceof CloudflareUnreachable || (e instanceof CloudflareRefused && e.status >= 500))
        throw new HostingError(
          'failed',
          `Cloudflare did not answer whether it made the Worker ${name}. Refresh the list of Workers before making it again.`
        );
      throw hostingErrorOf(e, 'create Cloudflare Workers', accountGone, NEEDS_WORKERS);
    }
    return siteOf(accountId, { name });
  }

  /**
   * The deployment taking the Worker's traffic now (#2656), by the name deployServer returns for one: a rollback in
   * Cloudflare's dashboard makes a deployment of its own, so it never reads as the last publish. Its address is the
   * Worker's workers.dev one while that is turned on.
   */
  async function liveDeployment(
    token: string,
    accountId: string,
    name: string,
    signal?: AbortSignal
  ): Promise<AdapterLiveDeployment | null> {
    const path = scriptPath(accountId, name);
    let latest: ReturnType<typeof latestDeployment>;
    let listed: unknown;
    try {
      listed = (await retried<unknown>(`${path}/deployments`, { auth: token, signal })).result;
      latest = latestDeployment(listed);
    } catch (e) {
      throw hostingErrorOf(e, 'read Cloudflare Workers', goneMessage(name), NEEDS_WORKERS);
    }
    if (!latest) {
      const list = Array.isArray(listed) ? listed : isObject(listed) && Array.isArray(listed.deployments) ? listed.deployments : null;
      if (list && !list.length) return null;
      throw new HostingError('failed', 'Cloudflare’s reply about the Worker could not be read. Try again.');
    }
    const deployId = latest.id ?? latest.versions.find((v) => v.percentage === 100)?.id ?? null;
    if (!deployId) throw new HostingError('failed', 'Cloudflare’s reply about the Worker could not be read. Try again.');
    // Wholly this deployment while one version takes all its traffic, and the Worker is where a publish leaves it (#2651):
    // served at workers.dev, or at a custom domain of its own.
    let whole = latest.versions.length === 1 && latest.versions[0].percentage === 100;
    // Its address, when Cloudflare says it: asked apart, so a Worker without one is still told about.
    let url: string | null = null;
    try {
      const route = (await retried<unknown>(`${path}/subdomain`, { auth: token, signal })).result;
      const on = isObject(route) && route.enabled === true;
      const sub = on ? (await retried<unknown>(`${accountPath(accountId)}/workers/subdomain`, { auth: token, signal })).result : null;
      const label = isObject(sub) ? sub.subdomain : null;
      if (typeof label === 'string' && SUBDOMAIN_RE.test(label)) url = siteUrl(`${name}.${label}.workers.dev`);
      // A publish turns workers.dev on for a Worker without a domain of its own: one turned off since is not as a
      // publish leaves it, so the next one goes out and turns it on again. Domains that cannot be listed say nothing.
      if (whole && !on) whole = !!(await domains.production(token, accountId, name, signal).catch(() => null))?.some((d) => d.enabled);
    } catch {
      if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
      whole = false;
    }
    return { deployId, deployedAt: latest.createdOn, url, ...(whole ? {} : { whole: false as const }) };
  }

  async function deployServer(token: string, request: ServerDeployRequest): Promise<DeployOutcome> {
    const { signal, artifact } = request;
    if (request.kind !== 'worker')
      throw new HostingError('unsupported-target', 'A site with a server goes to a Cloudflare Worker, not a Pages project.');
    if (artifact.provider !== 'cloudflare')
      throw new HostingError(
        'unsupported-target',
        'The site with a server was built for another host, so it was not published to Cloudflare.'
      );
    const name = request.siteId;
    const path = scriptPath(request.accountId, name);
    const total = artifact.assets.files.length;
    const progress = (done: number) => {
      // Said to the caller, and never a reason for the publish to fail.
      try {
        request.onProgress?.(Math.min(done, total), total);
      } catch {
        /* the count is only shown */
      }
    };
    const doing = 'publish to Cloudflare Workers';
    // Before the new version is sent, nothing can be live: every failure is definite, a cancellation `cancelled`.
    const before = (e: unknown, what = doing): HostingError =>
      signal.aborted || e instanceof Stopped
        ? new HostingError('cancelled', HOSTING_CANCELLED)
        : hostingErrorOf(e, what, goneMessage(name), NEEDS_WORKERS);

    // 1. The build, read and checked here first: its settings, its assets by key, its modules.
    let settings: WorkerSettings;
    const assets: { file: DeployFile; key: string }[] = [];
    const rules: Record<string, string> = {};
    const modules: { path: string; type: string; bytes: Buffer }[] = [];
    let graph: ImportGraph;
    const maps = new Map<string, Buffer | null>();
    /** Assets never sent (ignored, or rules sent as text): counted as done from the start. */
    let skipped = 0;
    try {
      settings = await settingsOf(artifact, now());
      const ignoreFile = artifact.assets.files.find((f) => f.path === '.assetsignore');
      const ignored = ignoreFile ? assetsIgnore((await bytesOf(ignoreFile)).toString('utf8')) : () => false;
      const owner = new Map<string, { sha256: string; ext: string }>();
      for (const file of artifact.assets.files) {
        if (signal.aborted) throw new Stopped();
        if ((RULE_FILES as readonly string[]).includes(file.path)) {
          rules[file.path] = (await bytesOf(file)).toString('utf8');
          skipped++;
          continue;
        }
        if (
          NEVER_SERVED.has(file.path) ||
          posix.basename(file.path) === '.assetsignore' ||
          SKIPPED_RE.test(file.path) ||
          ignored(file.path)
        ) {
          skipped++;
          continue;
        }
        if (file.size > CLOUDFLARE_MAX_ASSET)
          throw new HostingError(
            'failed',
            `${file.path} is larger than ${CLOUDFLARE_MAX_ASSET / 1024 / 1024} MB, the most Cloudflare serves in one file. Make it smaller, then publish again.`
          );
        const { key } = await keyOf(await bytesOf(file), file.path, signal);
        // Two different files can come to the same key (`abc` and an empty `x.YWJj`): Cloudflare would serve one for both.
        const ext = extensionOf(file.path);
        const was = owner.get(key);
        if (was && (was.sha256 !== file.sha256 || was.ext !== ext))
          throw new HostingError(
            'failed',
            `${file.path} cannot be told apart from another file of the website by Cloudflare. Rename it, then publish again.`
          );
        owner.set(key, { sha256: file.sha256, ext });
        assets.push({ file, key });
      }
      for (const file of artifact.server.files) {
        if (signal.aborted) throw new Stopped();
        const type = MODULE_TYPES[extensionOf(file.path).toLowerCase()];
        if (!type || file.path.split('/').includes('.vite')) continue;
        modules.push({ path: file.path, type, bytes: await bytesOf(file) });
      }
      const main = artifact.server.entries[0];
      if (!modules.some((m) => m.path === main && m.type === ESM))
        throw new HostingError('failed', `The Worker’s entry, ${main}, is not a JavaScript module, so nothing was published.`);
      const loads: { path: string; loads: ModuleLoad[] | null }[] = [];
      for (const m of modules) {
        if (signal.aborted) throw new Stopped();
        if (m.type === ESM) loads.push({ path: m.path, loads: await scanModule(m.bytes, signal) });
      }
      graph = graphOf(loads);
      // Each module's source map, to tell the site's own code from a library's (never uploaded).
      for (const m of modules) {
        if (signal.aborted) throw new Stopped();
        const map = artifact.server.files.find((f) => f.path === `${m.path}.map`);
        maps.set(m.path, map ? await bytesOf(map) : null);
      }
      if (signal.aborted) throw new Stopped();
    } catch (e) {
      throw before(e);
    }
    let problem: string | null;
    try {
      problem = await unavailableModuleOf(graph, maps, threads, signal);
    } catch (e) {
      throw before(e);
    }
    if (problem) throw new HostingError('failed', problem);
    // Password protected (#2619): the Worker's entry is the password check, the site's own Worker beside it, and it runs
    // before the static assets, or nothing goes up: the assets would be sent to anyone.
    if (request.passwordGate) {
      const entry = modules.find((m) => m.path === artifact.server.entries[0]);
      if (
        !entry ||
        !isWorkerGate(entry.bytes.toString('utf8')) ||
        !modules.some((m) => m.path === WORKER_SITE_MODULE && m.type === ESM) ||
        settings.assetConfig.run_worker_first !== true
      )
        throw new HostingError(
          'failed',
          'Password protected is on, but the website’s Worker was built without its password check in front of its files, so nothing was published. Publish again.'
        );
    }

    // 2. The address it will be served at: the account's workers.dev subdomain, and whether the Worker's route is on.
    let url: string;
    let route: { enabled: boolean; previews: boolean };
    try {
      let sub: unknown;
      try {
        sub = (await retried<unknown>(`${accountPath(request.accountId)}/workers/subdomain`, { auth: token, signal })).result;
      } catch (e) {
        if (e instanceof CloudflareRefused && (e.status === 404 || e.codes.includes(SCRIPT_MISSING)) && !signal.aborted)
          throw new HostingError('failed', NO_SUBDOMAIN);
        throw e;
      }
      const label = isObject(sub) ? sub.subdomain : null;
      if (typeof label !== 'string' || !SUBDOMAIN_RE.test(label)) throw new HostingError('failed', NO_SUBDOMAIN);
      const address = siteUrl(`${name}.${label}.workers.dev`);
      if (!address) throw new HostingError('failed', NO_SUBDOMAIN);
      url = address;
      const r = (await retried<unknown>(`${path}/subdomain`, { auth: token, signal })).result;
      route = { enabled: isObject(r) && r.enabled === true, previews: isObject(r) && r.previews_enabled === true };
    } catch (e) {
      throw before(e);
    }

    // 3. The assets: an upload session for the whole manifest, and the files Cloudflare is missing, a bucket at a time.
    /** Every upload token Cloudflare gave, each taken out of what is said. */
    const jwts: string[] = [];
    const uploading = (e: unknown, what = 'upload the website to Cloudflare'): HostingError => {
      const err = before(e, what);
      return new HostingError(err.code, redactSecrets(err.message, jwts));
    };
    let completion = '';
    try {
      const manifest: Record<string, { hash: string; size: number }> = {};
      for (const a of assets) manifest[`/${a.file.path}`] = { hash: a.key, size: a.file.size };
      const session = (await retried<unknown>(`${path}/assets-upload-session`, { auth: token, method: 'POST', json: { manifest }, signal }))
        .result;
      if (!isObject(session) || !jwtOk(session.jwt))
        throw new HostingError('failed', 'Cloudflare did not start the upload, so nothing was uploaded. Try again.');
      jwts.push(session.jwt);
      const known = new Map(assets.map((a) => [a.key, a.file] as const));
      const buckets = session.buckets ?? [];
      if (!Array.isArray(buckets) || !buckets.every((b) => Array.isArray(b) && b.every((k) => typeof k === 'string' && known.has(k))))
        throw new HostingError(
          'failed',
          'Cloudflare’s reply about the files it has could not be read, so nothing was uploaded. Try again.'
        );
      const missing = new Set((buckets as string[][]).flat());
      // Every path counts once Cloudflare has its key.
      const paths = new Map<string, number>();
      for (const a of assets) paths.set(a.key, (paths.get(a.key) ?? 0) + 1);
      let done = skipped + assets.filter((a) => !missing.has(a.key)).length;
      progress(done);
      completion = missing.size ? '' : session.jwt;
      const sent = new Set<string>();
      for (const bucket of buckets as string[][]) {
        const keys = [...new Set(bucket)].filter((k) => !sent.has(k));
        if (!keys.length) continue;
        const form = new FormData();
        let size = 0;
        for (const key of keys) {
          if (signal.aborted) throw new Stopped();
          const file = known.get(key)!;
          // Sent as hashed: the bytes the key was worked out from, not a buffer that may have changed since.
          const checked = await keyOf(await bytesOf(file), file.path, signal);
          if (checked.key !== key) throw new DeployListError(`${file.path} changed after the website was checked, so it was not uploaded.`);
          const value = checked.bytes.toString('base64');
          size += value.length;
          form.set(key, new Blob([value], { type: assetType(file.path) }), key);
        }
        if (signal.aborted) throw new Stopped();
        const answer = (
          await retried<unknown>(`${accountPath(request.accountId)}/workers/assets/upload?base64=true`, {
            auth: session.jwt,
            secrets: [token, ...jwts],
            method: 'POST',
            body: form,
            signal,
            timeoutMs: uploadMs(size),
            retryTimeout: false
          })
        ).result;
        for (const key of keys) sent.add(key);
        if (isObject(answer) && jwtOk(answer.jwt)) {
          completion = answer.jwt;
          jwts.push(answer.jwt);
        }
        done += keys.reduce((n, k) => n + (paths.get(k) ?? 0), 0);
        progress(done);
      }
      if (!completion)
        throw new HostingError(
          'failed',
          'Cloudflare did not confirm it has every file of the website, so nothing was published. Try again.'
        );
    } catch (e) {
      throw uploading(e);
    }

    // 4. The new version: its modules, the assets by the upload's token, and how it runs, made and deployed at once.
    const form = new FormData();
    form.set(
      'metadata',
      JSON.stringify({
        main_module: artifact.server.entries[0],
        compatibility_date: settings.compatibilityDate,
        compatibility_flags: settings.flags,
        bindings: [{ type: 'assets', name: settings.binding }],
        assets: { jwt: completion, config: { ...settings.assetConfig, ...rules } },
        // The secrets set on the Worker (its endpoints' variables) stay with every new version.
        keep_bindings: ['secret_text', 'secret_key']
      })
    );
    for (const m of modules) form.set(m.path, new Blob([new Uint8Array(m.bytes)], { type: m.type }), m.path);
    if (signal.aborted) throw new HostingError('cancelled', HOSTING_CANCELLED);
    // The new version goes live as it is uploaded: the Worker is still what it was (#2656).
    await request.beforeLive?.();

    let version: string | null;
    try {
      // Sent once: a new version is no file Cloudflare can be sent twice without a second going live.
      const result = (await call<unknown>(path, { auth: token, secrets: jwts, method: 'PUT', body: form, signal, timeoutMs: UPLOAD_MS }))
        .result;
      version = isObject(result) ? versionIdOf(result.deployment_id) : null;
    } catch (e) {
      // Cloudflare's own refusal (a 4xx with its error codes) made nothing. No answer, a 5xx, a timeout (408) or a bare
      // refusal from something between, or a cancellation, may have left it made.
      if (e instanceof CloudflareRefused && e.status >= 400 && e.status < 500 && e.status !== 408 && e.codes.length && !signal.aborted) {
        // Cloudflare's words about starting the code are not repeated: they can hold what the code read from its secrets.
        if (e.codes.includes(MISSING_MODULE))
          throw new HostingError(
            'failed',
            missingModuleMessage(graph, e.said) ??
              'Cloudflare could not start the site’s server code, so the new version was not published. Check that the site runs in the preview, then publish again.'
          );
        throw uploading(e, doing);
      }
      throw new HostingError('outcome-unknown', MAY_BE_LIVE);
    }
    if (!version) throw new HostingError('outcome-unknown', MAY_BE_LIVE);
    progress(total);

    /**
     * The Worker's workers.dev route turned on once the new version is live, if it was off. Cloudflare confirmed the
     * version, so this is not called off; one that fails leaves the version live without the address the app gives it,
     * and is said as a failure in its own words (an unknown outcome would be told as an upload cut off).
     */
    const routeOn = async (): Promise<string> => {
      if (route.enabled) return url;
      try {
        // Read again as it is changed: its preview setting is the author's, as it is now, not as it was at the start.
        const now = (await retried<unknown>(`${path}/subdomain`, { auth: token })).result;
        if (isObject(now) && now.enabled === true) return url;
        await retried<unknown>(`${path}/subdomain`, {
          auth: token,
          method: 'POST',
          json: { enabled: true, previews_enabled: isObject(now) ? now.previews_enabled === true : route.previews }
        });
      } catch {
        // Said as a failure, whose words the author is shown: the version is live, so it is no unknown upload.
        throw new HostingError(
          'failed',
          'The new version is live on Cloudflare, but Cloudflare did not turn on its workers.dev address, so the site has no address there yet. Turn on workers.dev in the Worker’s settings at Cloudflare, then publish again.',
          { live: true }
        );
      }
      return url;
    };

    /**
     * The address the new version is served at, once it is live (#2647). A Worker without a custom domain is served at
     * workers.dev, turned on if it was off, as before. One with a custom domain keeps workers.dev as the author left it,
     * and is served at its domain: the first that answers over HTTPS, the shortest first; with none answering yet (its
     * certificate still being issued), at workers.dev when that is on, otherwise at the domain it will be served at.
     * Only when Cloudflare could not list the domains, and workers.dev is off, is no address known: the version is live,
     * and that is said as a failure in its own words.
     */
    const addressOf = async (): Promise<string> => {
      let own: WorkerDomain[] | null;
      try {
        own = (await domains.production(token, request.accountId, name)).filter((d) => d.enabled);
      } catch {
        own = null;
      }
      if (own && !own.length) return routeOn();
      if (own) {
        const answers = await Promise.all(own.map((d) => domains.serves(d.hostname)));
        const live = siteUrl(own.find((_, i) => answers[i])?.hostname);
        if (live) return live;
      }
      let on = route.enabled;
      try {
        // Read again, as the author has it now.
        const r = (await retried<unknown>(`${path}/subdomain`, { auth: token })).result;
        if (isObject(r) && typeof r.enabled === 'boolean') on = r.enabled;
      } catch {
        /* as it was read before the publish */
      }
      if (on) return url;
      const preferred = siteUrl(own?.[0]?.hostname);
      if (preferred) return preferred;
      throw new HostingError(
        'failed',
        'The new version is live on Cloudflare, but Cloudflare could not list the Worker’s domains, so its workers.dev address was left off and the site’s address is not known. Check the Worker’s domains at Cloudflare.',
        { live: true }
      );
    };

    // 5. Followed until the new version takes all the Worker's traffic.
    const deadline = now() + DEPLOY_WAIT_MS;
    // Asked at once (Cloudflare deployed it as it took it), then again every POLL_MS.
    let wait = 0;
    let confirmed: string | null = null;
    while (confirmed === null) {
      const left = deadline - now();
      if (left <= 0)
        throw new HostingError(
          'outcome-unknown',
          'Cloudflare took too long to say whether the new version is live. Check the Worker at Cloudflare before publishing again.'
        );
      try {
        if (wait) await sleep(Math.min(wait, left), signal);
        wait = POLL_MS;
        // Asked again only with time left to answer; out of time, the loop says so.
        const remaining = deadline - now();
        if (remaining <= 0) continue;
        const latest = latestDeployment(
          (await call<unknown>(`${path}/deployments`, { auth: token, signal, timeoutMs: Math.min(REQUEST_MS, remaining) })).result
        );
        if (latest?.versions.some((v) => v.id === version && v.percentage === 100)) confirmed = latest.id ?? version;
      } catch (e) {
        // A busy moment or a dropped connection is waited out (as long as Cloudflare asks, within the time left);
        // anything else leaves it unknown.
        if (signal.aborted || !(e instanceof CloudflareUnreachable || busy(e))) throw new HostingError('outcome-unknown', MAY_BE_LIVE);
        if (e instanceof CloudflareRefused && e.retryAfterMs !== null) wait = Math.max(POLL_MS, e.retryAfterMs);
      }
    }
    return { deployId: confirmed, url: await addressOf() };
  }

  /**
   * A failure reading, setting or removing (`removing`) a secret, told without anything Cloudflare said: its words could
   * hold the value.
   */
  function secretError(e: unknown, name: string | null, target: EnvTarget, removing = false): HostingError {
    if (e instanceof HostingError) return e;
    const setting = name !== null;
    // What may have come of a write that got no definite answer.
    const unsure = removing ? 'the Worker may or may not still have it' : 'the Worker may or may not have the new value';
    const doing = removing ? 'remove' : 'set';
    if (e instanceof Stopped)
      return setting
        ? new HostingError('outcome-unknown', `${removing ? 'Removing' : 'Setting'} ${name} was called off, so ${unsure}.`)
        : new HostingError('cancelled', 'Canceled.');
    if (e instanceof CloudflareUnreachable)
      return setting
        ? new HostingError(
            'outcome-unknown',
            `Cloudflare stopped answering while ${name} was ${removing ? 'removed' : 'set'}, so ${unsure}.`
          )
        : new HostingError('failed', 'Cloudflare could not be reached. Check the internet connection, then try again.');
    if (!(e instanceof CloudflareRefused))
      return new HostingError(
        'failed',
        setting
          ? `${name} could not be ${removing ? 'removed from' : 'set on'} the Worker. Try again.`
          : 'The Worker’s secrets could not be read. Try again.'
      );
    if (tokenRefused(e)) return tokenRefusedError();
    // A timeout, or a refusal with none of Cloudflare's codes (something between), may have come after the change landed.
    if (setting && (e.status === 408 || !e.codes.length))
      return new HostingError(
        'outcome-unknown',
        `Cloudflare could not say whether it ${removing ? 'removed' : 'set'} ${name}, so ${unsure}.`
      );
    if (e.codes.some((c) => UNDEPLOYED_CODES.has(c)))
      return new HostingError(
        'failed',
        `Cloudflare could not ${doing} ${name ?? 'the secret'}: the Worker’s latest version was uploaded but never deployed. Deploy it at Cloudflare, or publish the site again, then ${doing} the variable.`,
        { remedy: setting }
      );
    if (e.status === 404 || e.codes.includes(SCRIPT_MISSING)) return new HostingError('not-found', goneMessage(target.siteId));
    if (e.status === 403)
      return permissionError(
        'workers',
        NEEDS_WORKERS.text(setting ? (removing ? 'remove the Worker’s secrets' : 'set the Worker’s secrets') : 'read the Worker’s secrets')
      );
    if (e.status === 429)
      return new HostingError('failed', 'Cloudflare is limiting requests made with this token. Wait a minute, then try again.');
    if (e.status >= 500)
      return setting
        ? new HostingError('outcome-unknown', `Cloudflare could not say whether it ${removing ? 'removed' : 'set'} ${name}, so ${unsure}.`)
        : new HostingError(
            'failed',
            `Cloudflare could not list the Worker’s secrets just now (it answered ${e.status}). Try again in a few minutes.`
          );
    return new HostingError(
      'failed',
      setting
        ? removing
          ? `Cloudflare refused to remove ${name} from the Worker.`
          : `Cloudflare refused to set ${name} on the Worker.`
        : 'Cloudflare refused to list the Worker’s secrets.'
    );
  }

  const envPath = (target: EnvTarget) => {
    if (target.kind !== 'worker')
      throw new HostingError('unsupported-target', 'Variables are set on a Cloudflare Worker, for a site with a server.');
    return `${scriptPath(target.accountId, target.siteId)}/secrets`;
  };

  async function listEnv(token: string, target: EnvTarget, names: readonly string[], signal?: AbortSignal): Promise<string[]> {
    let result: unknown;
    try {
      result = (await retried<unknown>(envPath(target), { auth: token, signal })).result;
    } catch (e) {
      throw secretError(e, null, target);
    }
    if (!Array.isArray(result)) throw new HostingError('failed', 'Cloudflare’s list of the Worker’s secrets could not be read. Try again.');
    const have = new Set(result.flatMap((s) => (isObject(s) && typeof s.name === 'string' ? [s.name] : [])));
    return names.filter((n) => have.has(n));
  }

  async function setEnv(
    token: string,
    target: EnvTarget,
    name: string,
    value: string,
    signal?: AbortSignal,
    owned?: readonly string[]
  ): Promise<{ redeployed: string } | void> {
    const path = envPath(target);
    return redeploying(token, target, signal, owned, async () => {
      try {
        // Sent once: Cloudflare deploys the live version again with each secret it sets.
        await call<unknown>(path, {
          auth: token,
          method: 'PUT',
          json: { name, text: value, type: 'secret_text' },
          secrets: [value],
          signal
        });
      } catch (e) {
        throw secretError(e, name, target);
      }
    });
  }

  /**
   * Remove secret `name` from the Worker (#3202): Cloudflare deploys the live version again without it, as it does to
   * set one. One the Worker does not have is removed already.
   */
  async function removeEnv(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    owned?: readonly string[]
  ): Promise<{ redeployed: string } | void> {
    const path = envPath(target);
    if (typeof name !== 'string' || !name) throw new HostingError('invalid', 'A variable needs a name.');
    return redeploying(token, target, signal, owned, async () => {
      try {
        // Sent once, as a secret is set.
        await call<unknown>(`${path}/${encodeURIComponent(name)}`, { auth: token, method: 'DELETE', signal });
        return true;
      } catch (e) {
        // A 404 that is not of the Worker itself: the secret is gone already, when the Worker's own list says so.
        if (!(e instanceof CloudflareRefused && e.status === 404 && !e.codes.includes(SCRIPT_MISSING)))
          throw secretError(e, name, target, true);
      }
      let listed: unknown;
      try {
        listed = (await retried<unknown>(path, { auth: token, signal })).result;
      } catch (e) {
        throw secretError(e, null, target);
      }
      // Only a list whose every entry is named says the secret is gone.
      if (!Array.isArray(listed) || !listed.every((s) => isObject(s) && typeof s.name === 'string'))
        throw new HostingError('failed', 'Cloudflare’s list of the Worker’s secrets could not be read. Try again.');
      if (listed.some((s) => isObject(s) && s.name === name))
        throw new HostingError('failed', `Cloudflare did not remove ${name} from the Worker. Try again.`);
      // Nothing was deployed for it.
      return false;
    });
  }

  /**
   * Change the Worker's secrets with `send`, which Cloudflare does by deploying its live version again, and say which
   * deployment that made (#2868): the project's own only when the Worker served the project's own (`owned`) just
   * before, and it is the one deployment made since. `send` says false when it changed nothing.
   */
  async function redeploying(
    token: string,
    target: EnvTarget,
    signal: AbortSignal | undefined,
    owned: readonly string[] | undefined,
    send: () => Promise<boolean | void>
  ): Promise<{ redeployed: string } | void> {
    const deployments = async () =>
      deploymentsOf((await retried<unknown>(`${scriptPath(target.accountId, target.siteId)}/deployments`, { auth: token, signal })).result);
    // What the Worker served just before, when the project counts some deployment there as its own (#2868).
    const before = owned?.length ? await deployments().catch(() => null) : null;
    if ((await send()) === false) return;
    // The secret's own deployment is the project's only when the Worker served the project's own just before, and it is
    // the one deployment made since: a new version, wholly live, of none deployed before (a rollback is an earlier one).
    const was = before?.[0];
    if (!was || !owned!.includes(was.id)) return;
    const after = await deployments().catch(() => null);
    const made = after?.[0];
    if (!made || after![1]?.id !== was.id || made.id === was.id || made.at <= was.at) return;
    if (made.versions.length !== 1 || made.versions[0].percentage !== 100) return;
    if (before!.some((d) => d.versions.some((v) => v.id === made.versions[0].id))) return;
    return { redeployed: made.id };
  }

  /**
   * Where a Worker is served: a custom domain of it that answers over HTTPS (Cloudflare lists one as soon as it is added,
   * while its certificate is still being issued, and says nothing of that), else its workers.dev address while that route
   * is on. A Worker with no custom domain and its route still off (a new one, before its first publish) is given its
   * workers.dev address too: that publish turns the route on (addressOf), so it is where the Worker will be served (#4007).
   * Null when it has a custom domain that does not answer yet and its route is off.
   */
  async function productionAddress(token: string, target: EnvTarget, signal?: AbortSignal): Promise<string | null> {
    const name = target.siteId;
    const path = scriptPath(target.accountId, name);
    const unreadable = 'Cloudflare’s reply about the Worker’s address could not be read. Try again.';
    try {
      const domains = (await retried<unknown>(`${accountPath(target.accountId)}/workers/domains?service=${name}`, { auth: token, signal }))
        .result;
      if (!Array.isArray(domains)) throw new HostingError('failed', unreadable);
      const own = domains.flatMap((d) => {
        if (
          !isObject(d) ||
          d.service !== name ||
          d.enabled === false ||
          (typeof d.environment === 'string' && d.environment !== 'production')
        )
          return [];
        const host = hostName(d.hostname);
        return host && !host.endsWith('.workers.dev') ? [host] : [];
      });
      const custom = await firstServing(byLength(own), probe, signal);
      if (custom) return siteUrl(custom);
      const hasDomain = own.length > 0;
      const route = (await retried<unknown>(`${path}/subdomain`, { auth: token, signal })).result;
      if (!isObject(route) || typeof route.enabled !== 'boolean') throw new HostingError('failed', unreadable);
      if (!route.enabled && hasDomain) return null;
      let sub: unknown;
      try {
        sub = (await retried<unknown>(`${accountPath(target.accountId)}/workers/subdomain`, { auth: token, signal })).result;
      } catch (e) {
        // An account that has registered no workers.dev subdomain.
        if (e instanceof CloudflareRefused && e.status === 404 && !signal?.aborted) return null;
        throw e;
      }
      const label = isObject(sub) ? sub.subdomain : null;
      if (typeof label !== 'string' || !SUBDOMAIN_RE.test(label)) throw new HostingError('failed', unreadable);
      return siteUrl(`${name}.${label}.workers.dev`);
    } catch (e) {
      if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
      throw hostingErrorOf(e, 'read the Worker’s address', goneMessage(name), NEEDS_WORKERS);
    }
  }

  /** Whether `token` reaches Worker `target.siteId` (provider.ts checkTarget): its route, read as a deployment reads it. */
  async function checkWorker(token: string, target: EnvTarget, signal: AbortSignal): Promise<void> {
    try {
      await call<unknown>(`${scriptPath(target.accountId, target.siteId)}/subdomain`, { auth: token, signal });
    } catch (e) {
      throw targetCheckError(
        e,
        NEEDS_WORKERS,
        'publish to this Worker',
        goneMessage(target.siteId),
        (r) => r.status === 404 || r.codes.includes(SCRIPT_MISSING)
      );
    }
  }

  return {
    scriptsByAccount,
    siteOf,
    createWorker,
    accountSubdomain,
    liveDeployment,
    deployServer,
    productionAddress,
    listEnv,
    setEnv,
    removeEnv,
    checkWorker,
    addDomain: domains.addDomain,
    listDomains: domains.listDomains,
    getDomain: domains.getDomain,
    removeDomain: domains.removeDomain
  };
}
