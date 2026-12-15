/** What the project's preview server may do. Kept apart from the worker so it can be tested. */
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { isPreviewTarget } from '@shared/live/preview';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

/**
 * Folders of the project the dev server does not watch (nor a cloud drive's conflict copies of them), and the build
 * configuration files it does not either.
 */
const UNWATCHED_DIRS = [
  '.siteorigin',
  'siteorigin',
  'build',
  'node_modules',
  '.svelte-kit/output',
  '.svelte-kit/cloudflare',
  '.svelte-kit/cache',
  '.vercel',
  '.netlify',
  '.wrangler',
  '.git',
  'test-results'
];
/** Watched themselves in part, so only a cloud drive's conflict copies of them, which nothing uses, are left out. */
const UNWATCHED_COPIES = ['.svelte-kit'];
/**
 * What a cloud drive (iCloud) puts after a folder's name for a conflict copy of it, numbered from 2: `node_modules 2`,
 * `… 3`, …, and before a file's extension (`lock 2.json`). Written for find's extended expressions too, so no `\d`.
 */
export const CONFLICT_NUMBER = ' ([2-9]|[1-9][0-9]+)';
const CONFLICT_COPY = new RegExp(`^${CONFLICT_NUMBER}(/|$)`);
const COPIED_FOLDER = new RegExp(`^(.+)${CONFLICT_NUMBER}$`);
const COPIED_FILE = new RegExp(`^(.+)${CONFLICT_NUMBER}(\\.[^. ]+)$`);

/**
 * The name `name` is a cloud drive's conflict copy of (`node_modules` for `node_modules 2`, `lock.json` for
 * `lock 3.json`, as a file), or null when it is no such copy.
 */
export function conflictCopyOf(name: string, as: 'folder' | 'file' = 'folder'): string | null {
  const m = (as === 'file' ? COPIED_FILE : COPIED_FOLDER).exec(name);
  return m ? m[1] + (as === 'file' ? m[3] : '') : null;
}
const UNWATCHED_FILES = ['vite.config.js', 'vite.config.ts', 'svelte.config.js', 'package.json', 'package-lock.json'];
/** The local environment files at the project's top (any case, as a Windows path is compared). */
export const LOCAL_ENV = /^\.env(\..*)?$/i;

/**
 * What the dev server does not watch, anchored to the project root (src/lib/siteorigin must stay watched). Build
 * configuration is not watched: a changed config must go through the editor's trust check, not an automatic restart.
 * Nor are the local environment files at the top (.env and the rest): the editor restarts the preview for those.
 *
 * Vite's watcher asks with forward slashes on every platform (`C:/Users/…` on Windows) and the publication gate with
 * the platform's own separators, so on Windows both spellings, and any case, name the same file. Anything else would
 * leave all of these watched there: the editor's own data, the build configuration, and the folder a component
 * preview is prepared in, which a watched folder's open handle keeps from being renamed into place.
 */
export function unwatched(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  publicationTempPrefix?: string
): (path: string) => boolean {
  const windows = platform === 'win32';
  const norm = (p: string) => {
    const s = (windows ? p.replace(/\\/g, '/') : p).replace(/\/+$/, '');
    return windows ? s.toLowerCase() : s;
  };
  // Vite asks about every file more than once. Compare the project path once per lookup,
  // then compare short names, even when a project lives deep inside another folder.
  const top = norm(dir) + '/';
  const files = new Set(UNWATCHED_FILES);
  const dirs = new Set(UNWATCHED_DIRS);
  const below = UNWATCHED_DIRS.map((d) => d + '/');
  const copied = [...UNWATCHED_DIRS, ...UNWATCHED_COPIES];
  return (path: string) => {
    const absolute = norm(path);
    if (!absolute.startsWith(top)) return false;
    const p = absolute.slice(top.length);
    // A staged write's final name is still watched. A large import can otherwise hand Vite several
    // events per file before a single one takes its name. Do not ignore arbitrary .tmp files.
    if (publicationTempPrefix && p.endsWith('.tmp')) {
      const name = p.slice(p.lastIndexOf('/') + 1);
      if (name.startsWith(publicationTempPrefix) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(publicationTempPrefix.length))) return true;
    }
    if (dirs.has(p)) return true;
    for (const folder of below) if (p.startsWith(folder)) return true;
    if (p.includes(' ')) for (const folder of copied) if (p.startsWith(folder) && CONFLICT_COPY.test(p.slice(folder.length))) return true;
    // The local environment files Vite reads (.env, .env.local, .env.development, …, and the editor's own temporary
    // copies of one): Vite would restart the server in place when one changed, around the publication gate; the editor
    // starts the preview again itself once it has changed one (#1481).
    return !p.includes('/') && (files.has(p) || LOCAL_ENV.test(p));
  };
}

/** A folder's real path, with every link resolved; the path as given when it does not exist yet. */
export function canonicalDir(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/**
 * The installed packages of website tools at `root` (project-tools.ts), by their real path, when they are outside the
 * project `dir` (a real path): what the preview may serve of them (previewFsPolicy). Null for tools in the project,
 * which its own folder already covers. Never the path as given: only packages that are really there may be served.
 */
export function externalTools(dir: string, root: string): string | null {
  let modules: string;
  try {
    modules = realpathSync.native(join(root, 'node_modules'));
  } catch {
    // Nothing there to serve: loading Vite from them says what is wrong.
    return null;
  }
  const rel = relative(dir, modules);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) ? null : modules;
}

/** The drive a Windows path is on (`C`), upper case; null for a path with none. */
const driveOf = (path: string) => /^([A-Za-z]):[\\/]/.exec(path)?.[1].toUpperCase() ?? null;

/**
 * The file an import names when it is really a whole path on another drive than the project `dir`'s (Windows), which
 * SvelteKit writes for a component it supplies itself (a root layout or error page the project has none of): relative
 * to its generated files in the browser's import (`./C:/tools/…`), and from the project's root in its server's
 * (`/C:/tools/…`). Null for any other import, a path on the project's own drive among them.
 */
export function crossDriveImport(id: string, dir: string): string | null {
  const file = /^(?:(?:\.\.?\/)+|\/)([A-Za-z]:\/.*)$/.exec(id)?.[1] ?? null;
  const drive = driveOf(dir);
  return file && drive && driveOf(file) !== drive ? file : null;
}

/**
 * The file a request for a file outside the project (`/@fs/C:/tools/…`) asks for when it is on another drive than the
 * project `dir`'s (Windows): Vite serves such a request from the drive the preview runs on, where it is not. Null for
 * any other request.
 */
export function crossDriveFile(url: string, dir: string): string | null {
  const path = /^\/@fs\/([A-Za-z]:\/[^?#]*)/.exec(url)?.[1];
  if (!path) return null;
  let file: string;
  try {
    file = decodeURIComponent(path);
  } catch {
    return null;
  }
  // Only a plain path, spelled one way: no step up or aside (`..`, `.`, an empty step, a backslash, which Windows reads
  // as a separator too), and nothing a name never holds; Vite's rules are only sure of a path written so.
  if (
    /[\\\0:*?"<>|]/.test(file.slice(2)) ||
    file
      .split('/')
      .slice(1)
      .some((part) => part === '' || part === '..' || part === '.')
  )
    return null;
  const drive = driveOf(dir);
  return drive && driveOf(file) !== drive ? file : null;
}

/** What a package's file the browser loads as it is (a font, a picture) is served as, by its extension. */
export const RAW_TYPES: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript'
};

/**
 * What runs a project on one drive from tools on another (Windows), where Vite resolves neither SvelteKit's imports of
 * its own components (crossDriveImport) nor the browser's requests for a package's files (crossDriveFile): each is
 * taken as the file it names, and a file is served only where Vite's own rules serve it (`allowed`: Vite's
 * isFileLoadingAllowed, its allow list and deny patterns). `allowed` is null for a build, which serves nothing.
 * Nothing on any other platform.
 */
export function crossDrivePlugin(
  dir: string,
  allowed: ((config: ResolvedConfig, file: string) => boolean) | null,
  platform: NodeJS.Platform = process.platform
): Plugin {
  const windows = platform === 'win32';
  return {
    name: 'siteorigin-cross-drive',
    enforce: 'pre',
    resolveId(id, importer, options) {
      // The server's form (`/C:/…`) is only ever SvelteKit's own load of a component, which no module imports: Vite
      // gives such a load the index.html of its root (the project's, unless its config says otherwise) as its importer.
      const loaded = !importer || /[\\/]index\.html$/i.test(importer);
      const file = windows && (loaded || !id.startsWith('/')) ? crossDriveImport(id, dir) : null;
      return file ? this.resolve(file, importer, { ...options, skipSelf: true }) : null;
    },
    configureServer(server) {
      if (!windows || !allowed) return;
      // After Vite's own middlewares and before SvelteKit's pages: only a request Vite found no file for reaches it.
      return () => {
        server.middlewares.use((req, res, next) => {
          // The address as asked, which Vite has rewritten by now, without the site's base path.
          const asked = (req as { originalUrl?: string }).originalUrl ?? req.url ?? '';
          const base = server.config.base || '/';
          const url = base !== '/' && asked.startsWith(base) ? asked.slice(base.length - 1) : asked;
          const file = req.method === 'GET' || req.method === 'HEAD' ? crossDriveFile(url, dir) : null;
          if (!file || !allowed(server.config, file)) return next();
          let size: number;
          try {
            // Where it really is, too: a link in an allowed folder never serves what is outside it, or denied.
            if (!allowed(server.config, realpathSync.native(file).replaceAll('\\', '/'))) return next();
            const st = statSync(file);
            if (!st.isFile()) return next();
            size = st.size;
          } catch {
            return next();
          }
          res.setHeader('Content-Type', RAW_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream');
          res.setHeader('Content-Length', size);
          for (const [name, value] of Object.entries(server.config.server.headers ?? {}))
            if (value !== undefined) res.setHeader(name, value);
          if (req.method === 'HEAD') return void res.end();
          const stream = createReadStream(file);
          res.on('close', () => stream.destroy());
          stream.on('error', () => res.destroy()).pipe(res);
        });
      };
    }
  };
}

/**
 * Is `file` really inside `root`, after resolving links? A link planted in the editor's cache must never make
 * the preview serve a file from elsewhere on the computer.
 */
export function realFileInside(root: string, file: string): boolean {
  try {
    const r = realpathSync.native(root);
    const f = realpathSync.native(file);
    return f !== r && f.startsWith(r.endsWith(sep) ? r : r + sep);
  } catch {
    return false;
  }
}

/**
 * Only the editor may frame the preview: app://editor in packaged builds, plus the loopback dev server the
 * editor itself is served from in development.
 */
export function frameAncestorsCsp(packaged: boolean): string {
  return packaged ? 'frame-ancestors app://editor' : 'frame-ancestors app://editor http://127.0.0.1:* http://localhost:*';
}

/**
 * What the preview server may serve from disk: the project folder only, never the editor's private data or
 * secrets, nor the project's private brief (#518) and any copy of it an editor left beside it, nor the handover note for
 * whoever the project goes to (#2406), which is no part of the website, nor its external
 * sources' settings and any copy of a credential file (#676), nor the modules SvelteKit writes with the endpoints'
 * private environment variables in them as the dev server reads them from .env (#1481), in its output folder whatever
 * it is named (`.svelte-kit/generated/dev/env/…` by default): its public ones, which pages do load, hold none. Vite's own defaults are repeated because setting `deny` replaces them.
 * `tools`: the installed packages of website tools kept outside the project (externalTools), and nothing else of where
 * they are: the modules Vite and SvelteKit serve from them (SvelteKit's runtime, the packages a page imports).
 */
/**
 * The header the host's live session tunnel marks every guest's preview request with (src/main/live/preview-proxy.ts).
 * A guest is shown the site and nothing more: the project's own dev-server proxy rules, which pass requests on to other
 * servers, never apply to one of its requests.
 */
export const LIVE_GUEST_HEADER = 'x-siteorigin-live-guest';

type GuestReq = { headers: Record<string, string | string[] | undefined>; url?: string };
type GuestRes = {
  statusCode: number;
  writableEnded?: boolean;
  headersSent?: boolean;
  setHeader(name: string, value: string): unknown;
  getHeader?(name: string): unknown;
  removeHeader?(name: string): unknown;
  end(...args: unknown[]): unknown;
};
type Bypass = (this: unknown, req: GuestReq, res: GuestRes | undefined, options: unknown) => unknown;
type ProxyServer = { on(event: 'proxyReq', fn: (proxyReq: { destroy(error?: Error): void }, req: GuestReq) => void): unknown };
type ProxyRule = {
  bypass?: Bypass;
  configure?: (this: unknown, proxy: ProxyServer, options: ProxyRule) => void;
  [option: string]: unknown;
};

const isGuest = (req: GuestReq) => req.headers[LIVE_GUEST_HEADER] !== undefined;

/**
 * What stands in for the browser's WebSocket in the Vite client a guest is sent: a socket that says it is open, never
 * hears anything, and drops what it is given. The client then neither tries the hot update socket nor falls back to
 * another address, and has no failure to log or to reload over, while everything else it does (putting the page's
 * styles in, the modules' hot contexts) works as before. Declared at the top of the module, it is the name the client's
 * own code finds in place of the browser's.
 */
const INERT_SOCKET =
  'const WebSocket = class { static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3; CONNECTING = 0; OPEN = 1; CLOSING = 2; CLOSED = 3; readyState = 1; protocol = ""; bufferedAmount = 0; constructor(url) { this.url = String(url); } addEventListener() {} removeEventListener() {} send() {} close() {} };\n';

/** The source map comments a served module ends with: Vite's own, inline, carries the module's whole text. */
const SOURCE_MAP_COMMENT = /^\/\/[#@] sourceMappingURL=.*$/gm;

/**
 * The text of a response to a guest that held the host's hot update socket token, which only the Vite client does:
 * without the token, without the source map that would carry it again, and, for the client's code, with the inert
 * socket in place of the browser's.
 */
export function guestViteClient(text: string, token: string, script: boolean): string {
  const body = text.split(token).join('').replace(SOURCE_MAP_COMMENT, '');
  return script ? INERT_SOCKET + body : body;
}

/**
 * Have whatever answers a guest's request send the Vite client the guest can use (guestViteClient) in place of the one
 * the editor's preview is sent. A guest's page follows the host's edits through the live session, whose tunnel carries
 * no WebSocket, so the client's hot update socket could only fail. Chosen by what is about to be sent, not by the
 * address asked for, so every way the client can be named, or rewritten to after this runs, is covered.
 */
function sendGuestClient(res: GuestRes, token: string) {
  const end = res.end;
  res.end = function (this: GuestRes, ...args: unknown[]) {
    const [chunk, ...rest] = args;
    const holds = (typeof chunk === 'string' || Buffer.isBuffer(chunk)) && chunk.includes(token);
    if (!holds || res.headersSent) return end.apply(this, args);
    // Any script type the project's own headers may give it; only a source map or other JSON takes no socket.
    const script = !/(^|[/+])json$/i.test(
      String(res.getHeader?.('content-type') ?? '')
        .split(';', 1)[0]
        .trim()
    );
    const text =
      typeof chunk === 'string'
        ? Buffer.from(chunk, typeof rest[0] === 'string' ? (rest[0] as BufferEncoding) : 'utf8').toString('utf8')
        : chunk.toString('utf8');
    const body = Buffer.from(guestViteClient(text, token, script), 'utf8');
    if (res.getHeader?.('content-length') !== undefined) res.setHeader('Content-Length', String(body.length));
    // The editor's validator names the editor's client: kept, a guest could revalidate one body against the other.
    res.removeHeader?.('etag');
    const done = rest.find((arg) => typeof arg === 'function');
    return done ? end.call(this, body, done) : end.call(this, body);
  };
}

/**
 * A Vite plugin that shows a live session guest the project's site and nothing more, wherever another plugin or the
 * project's own configuration would take its request:
 * - A guest is never sent the editor's Vite client, with its hot update socket and the socket's token, but one that
 *   tries no socket (sendGuestClient): the live session keeps a guest's page up to date.
 * - A guest's request whose address, as the other plugins' middleware leaves it, is no longer a place in the preview
 *   (one of the dev server's own routes, such as `__open-in-editor`, that something rewrote it to) is not found. The
 *   plugin runs last, so it sees the address as Vite's own middleware will.
 * - The project's `server.proxy` rules never send a guest's request on to another server. Each rule's `bypass` is
 *   wrapped where Vite decides to forward: a local answer the project's own bypass gives stands (one it sent itself,
 *   or a local address that is a place in the preview), and anything else is not found. A rule's own `configure` that
 *   sets another bypass has it wrapped too, and whatever the options end up saying, a guest's request about to be
 *   sent on is stopped before anything of it leaves. Vite reads the rules to install its proxy only after every
 *   plugin's configureServer has run.
 */
export function liveGuestPlugin() {
  const guarded = new WeakSet<Bypass>();
  const guard = (own: Bypass | undefined): Bypass => {
    const bypass: Bypass = async function (this: unknown, req, res, options) {
      const local = own ? await own.call(this, req, res, options) : undefined;
      if (!isGuest(req)) return local;
      // Answered by the project's own code: a local address tells Vite it has been served, so it forwards nothing.
      if (res?.writableEnded) return typeof local === 'string' ? local : (req.url ?? '/');
      if (typeof local === 'string' && isPreviewTarget(local)) return local;
      return false;
    };
    guarded.add(bypass);
    return bypass;
  };
  return {
    name: 'siteorigin-live-guest',
    enforce: 'post' as const,
    configureServer(server: {
      config: { webSocketToken?: string; server: { proxy?: Record<string, string | ProxyRule | null | undefined> } };
      middlewares: { use: (fn: (req: GuestReq, res: GuestRes, next: () => void) => void) => unknown };
    }) {
      const token = server.config.webSocketToken;
      server.middlewares.use((req, res, next) => {
        if (!isGuest(req)) return next();
        if (token) sendGuestClient(res, token);
        if (isPreviewTarget(req.url ?? '')) return next();
        res.statusCode = 404;
        res.setHeader('content-type', 'text/plain; charset=utf-8');
        res.end('Not found.');
      });
      const rules = server.config.server.proxy;
      if (!rules) return;
      for (const [context, rule] of Object.entries(rules)) {
        if (!rule) continue;
        // A rule given as a target is read by Vite as this.
        const options: ProxyRule = typeof rule === 'string' ? { target: rule, changeOrigin: true } : rule;
        const configure = options.configure;
        rules[context] = {
          ...options,
          bypass: guard(options.bypass),
          configure(this: unknown, proxy: ProxyServer, opts: ProxyRule) {
            configure?.call(this, proxy, opts);
            if (!opts.bypass || !guarded.has(opts.bypass)) opts.bypass = guard(opts.bypass);
            proxy.on('proxyReq', (proxyReq, req) => {
              if (isGuest(req)) proxyReq.destroy(new Error('A live session guest’s request is never sent on.'));
            });
          }
        };
      }
    }
  };
}

export function previewFsPolicy(dir: string, tools?: string) {
  return {
    strict: true,
    allow: [dir, ...(tools ? [tools] : [])],
    deny: [
      '.env',
      '.env.*',
      '.dev.vars',
      '.dev.vars.*',
      '**/.wrangler/**',
      '**/.vercel/**',
      '**/.netlify/**',
      '**/.svelte-kit/cloudflare/**',
      '*.{crt,pem,key,p12,pfx,cer,der}',
      '.npmrc',
      '.yarnrc.yml',
      '**/.git/**',
      '**/.siteorigin/**',
      // A sync tool's copy of it (`.siteorigin 2`, `.siteorigin (Someone's conflicted copy)`), staged proposals and all.
      '**/.siteorigin */**',
      // The project's manifest: the author's own name for it (#4144) and settings that are theirs alone.
      '**/siteorigin.project.json*',
      '**/siteorigin/brief.json*',
      '**/siteorigin/.brief.json*',
      '**/siteorigin/#brief.json#',
      '**/siteorigin/*handover*.json*',
      // What a WordPress import found (#5770): old addresses and missing files, the project's and never the website's.
      '**/siteorigin/*wordpress-migration.json*',
      '**/siteorigin/*wordpress-migration (*.json*',
      '**/siteorigin/*tasks*.json*',
      '**/siteorigin/sources/**',
      '**/*source-secrets*.json*',
      '**/*api-keys*.json*',
      '**/*remote-credentials*.json*',
      '**/*hosting-credentials*.json*',
      '**/*web-server-credentials*.json*',
      '**/*siteorigin-ai-session*.json*',
      '**/*editorial-keys*.json*',
      '**/generated/*/env/config.js',
      '**/generated/*/env/private/**'
    ]
  };
}

type HeaderValue = string | number | readonly string[];
type Res = { setHeader(k: string, v: HeaderValue): unknown; removeHeader(k: string): void };

/**
 * Each preview server's pages are an origin-keyed agent cluster, which Chromium gives a renderer process of its own
 * (#1808). Every preview server listens on a port of its own, so without it each opening's pages share one site,
 * `http://127.0.0.1`, and a project opened again within the moment Chromium keeps the last one's renderer lands in it:
 * that renderer's memory cache keeps the scripts every earlier opening loaded (Vite's dependencies and SvelteKit's
 * runtime, which Vite serves as immutable), under addresses no page will ask for again, so it grows by every opening's
 * worth, some 9 MiB on the Business starter. With its own renderer, an opening's pages take nothing from the one before,
 * and the old renderer goes, with everything it held, once its frames do.
 */
export const ORIGIN_AGENT_CLUSTER = '?1';

/**
 * Give a response the frame policy, and keep it when the project sets headers of its own. The frame-ancestors policy:
 * a project's own policy is sent alongside, never instead, and browsers enforce every policy a response carries. The
 * origin-keyed agent cluster: a project's own value is not sent, since the first page Chromium sees from an origin
 * decides for every page of it (a `?0` from a project's hook would put the preview back in a shared renderer).
 */
export function enforceFramePolicy(res: Res, csp: string) {
  const set = res.setHeader;
  const remove = res.removeHeader;
  const lower = (name: string) => String(name).toLowerCase();
  const isPolicy = (name: string) => lower(name) === 'content-security-policy';
  const isCluster = (name: string) => lower(name) === 'origin-agent-cluster';
  set.call(res, 'Content-Security-Policy', csp);
  set.call(res, 'Origin-Agent-Cluster', ORIGIN_AGENT_CLUSTER);
  res.setHeader = function (this: Res, name: string, value: HeaderValue) {
    if (isCluster(name)) return set.call(this, 'Origin-Agent-Cluster', ORIGIN_AGENT_CLUSTER);
    if (!isPolicy(name)) return set.call(this, name, value);
    const theirs = (Array.isArray(value) ? value : [value]).map(String).filter((v) => v !== csp);
    return set.call(this, name, [csp, ...theirs]);
  };
  // Removing the project's policy leaves the frame policy in place, and the cluster stays.
  res.removeHeader = function (this: Res, name: string) {
    if (isPolicy(name)) set.call(this, 'Content-Security-Policy', csp);
    else if (isCluster(name)) set.call(this, 'Origin-Agent-Cluster', ORIGIN_AGENT_CLUSTER);
    else remove.call(this, name);
  };
}

/**
 * A Vite plugin that sends the frame policy (`enforceFramePolicy`) with every response: SvelteKit's rendered pages,
 * the project's static files and Vite's own. It is set on the HTTP server itself, before any middleware runs:
 * SvelteKit serves `static/` from a middleware registered ahead of every other plugin's that never passes the
 * request on, and Vite's `server.headers` only covers the responses Vite itself writes.
 */
export function framePolicyPlugin(csp: string) {
  const enforce = (res: Res) => enforceFramePolicy(res, csp);
  return {
    name: 'siteorigin-frame-policy',
    configureServer(server: {
      httpServer: { prependListener(event: 'request', fn: (req: unknown, res: Res) => void): unknown } | null;
      middlewares: { use: (fn: (req: unknown, res: Res, next: () => void) => void) => void };
    }) {
      if (server.httpServer) server.httpServer.prependListener('request', (_req, res) => enforce(res));
      // Middleware mode has no server of its own; the earliest middleware is the closest.
      else
        server.middlewares.use((_req, res, next) => {
          enforce(res);
          next();
        });
    }
  };
}
