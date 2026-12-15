/**
 * The preview's editor instrumentation, as a Vite plugin: serves the editor's instrumented variants from
 * .siteorigin/cache/dev in place of the project's own source files, the selection bridge as a virtual module, and
 * isolated component previews (see @shared/component-preview) from the files the editor prepared for each in the
 * same cache. Kept apart from the worker so it can be tested.
 */
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  promises as fsp,
  readFileSync,
  realpathSync,
  statSync,
  type BigIntStats
} from 'node:fs';
import { extname, join, posix, relative, sep } from 'node:path';
import { stampOf, statTrusted } from '@shared/file-stamp';
import { EDIT_HOLD_JS, HIDE_FRAME_SCROLLBAR_JS, HYDRATED_PAGE_JS, VITE_OVERLAY_WATCH_JS } from '@shared/preview-frame';
import {
  ISOLATED_DIR,
  PREVIEW_COMPONENT_STYLES,
  PREVIEW_KEY,
  PREVIEW_MEDIA_DIR,
  PREVIEW_META,
  PREVIEW_MODULE,
  PREVIEW_PAGE_STYLES,
  PREVIEW_PROJECT_STYLES,
  PREVIEW_SITE_STYLES,
  PREVIEW_SURROUND,
  SURROUND_MAX_CHARS,
  previewKeyOf,
  previewSurround,
  type PreviewSurround
} from '@shared/component-preview';
// The bridge with every module it imports, as one script (scripts/browser-bundle.ts): the site's Vite serves it as is.
import bridgeSource from './bridge.client.js?bundle';
import { RAW_TYPES, realFileInside } from './policy';
import { isolatedPreviewPath, plainModuleId, projectSrcPath, wholeModuleId } from './paths';
import { PREVIEW_CLIENT_DIRECTORY } from './preview-ready';
import { SHOP_CONNECTION_PATH, type ShopView } from '@shared/shop-view';
import { keepPageThroughAppTemplate, type TemplateServer } from './app-template';

/** The benchmark's counters (scripts/perf/README.md), given only while marks are on. */
type DevCount = (name: 'outsideHashes' | 'outsideHashedBytes', by?: number) => void;

/** Opened for reading without waiting: a pipe at a generated file's path must never hold the preview up. */
const OPEN_READ = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0);
/** How long a file's stat must stand unchanged before it can stand for its bytes: as long as the editor's session waits. */
const SETTLE_MS = 3000;
/** The most verified digests a preview keeps: more generated modules than a site's pages load, a few hundred bytes each. */
export const DIGESTS_KEPT = 512;
/** The editor's shop connection of a site with no store to read (generator/commerce shopConnectionJs). */
const STORELESS = /^export const connection = null;$/m;

/** The stat of the regular file a new handle on the path reaches; 'missing' when nothing is there. */
function handleStat(file: string): BigIntStats | 'missing' | 'failed' {
  let fd: number;
  try {
    fd = openSync(file, OPEN_READ);
  } catch (e) {
    return isMissing(e) ? 'missing' : 'failed';
  }
  try {
    const st = fstatSync(fd, { bigint: true });
    // Only a regular file is read: a pipe or device could block, or never end.
    return st.isFile() ? st : 'failed';
  } catch {
    return 'failed';
  } finally {
    closeSync(fd);
  }
}

/**
 * A regular file's bytes with the stat they were read under, both through one handle: kept only when that stat did
 * not change while they were read and a new handle on the path, opened while the first is still held (so no new file
 * can take the old one's place on the disk), still reaches the same file. So the bytes are the file's under that
 * stat however it is replaced meanwhile. 'failed' when it cannot be read, or changed under each read.
 */
function readSettled(file: string): { bytes: Buffer; st: BigIntStats } | 'missing' | 'failed' {
  for (let attempt = 0; attempt < 2; attempt++) {
    let fd: number;
    try {
      fd = openSync(file, OPEN_READ);
    } catch (e) {
      return isMissing(e) ? 'missing' : 'failed';
    }
    let now: ReturnType<typeof handleStat>;
    let read: { bytes: Buffer; st: BigIntStats } | null = null;
    try {
      const before = fstatSync(fd, { bigint: true });
      if (!before.isFile()) return 'failed';
      const bytes = readFileSync(fd);
      if (stampOf(fstatSync(fd, { bigint: true })) === stampOf(before)) read = { bytes, st: before };
      now = handleStat(file);
    } catch {
      return 'failed';
    } finally {
      closeSync(fd);
    }
    if (now === 'missing') return 'missing';
    if (read && now !== 'failed' && stampOf(now) === stampOf(read.st)) return read;
  }
  return 'failed';
}

/** Nothing at the path: the file, or a folder above it, is not there. */
function isMissing(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Nothing at all at the path: not even a link to something missing, or anything that cannot be looked at. */
function nothingAt(file: string): boolean {
  try {
    lstatSync(file);
    return false;
  } catch (e) {
    return isMissing(e);
  }
}

/**
 * Whether the project's generated files are still what the editor generated, as the hashes it writes next to the
 * variants (before the project files themselves) record them. Kept for one project, per plugin: those hashes as last
 * read, while their file's stat stands for them, and the digest of each project file verified, while its stat does,
 * so a module loaded for the server's render and again for the browser's is read and hashed once (#4401). Where
 * each file leads is looked at again on every load: a link put in place of a folder above a file changes no stat of
 * the file's own.
 */
function cleanFiles(dir: string, count?: DevCount) {
  const cache = join(dir, '.siteorigin', 'cache', 'dev');
  const file = join(cache, '.clean-hashes.json');
  let manifest: {
    stamp: string;
    trusted: boolean;
    files: Record<string, string>;
    /** The paths named, by path ignoring case, made when first needed: null for a path two entries share. */
    folded?: Map<string, string | null>;
  } | null = null;
  /** Verified digests by project path, the least recently used first. */
  const digests = new Map<string, { stamp: string; hash: string }>();
  /** A project path as the digests are kept by: Windows names a file in any case. */
  const keyOf = (rel: string) => (process.platform === 'win32' ? rel.toLowerCase() : rel);
  const none = (): Record<string, string> => {
    manifest = null;
    digests.clear();
    return {};
  };
  /** The hashes the editor expects now: none while its file is missing, unreadable, or not really in the cache. */
  const expected = (): Record<string, string> => {
    if (!realFileInside(cache, file) || !realFileInside(dir, file)) return none();
    const now = Date.now();
    const st = handleStat(file);
    if (typeof st === 'string') return none();
    if (manifest?.trusted && manifest.stamp === stampOf(st) && statTrusted(st, now, SETTLE_MS)) return manifest.files;
    const read = readSettled(file);
    if (typeof read === 'string') return none();
    let files: unknown;
    try {
      files = JSON.parse(read.bytes.toString('utf8'));
    } catch {
      return none();
    }
    if (!files || typeof files !== 'object' || Array.isArray(files)) return none();
    const next = files as Record<string, string>;
    // A publication let go of a file, or changed it: its digest is let go of too.
    for (const [rel, hash] of Object.entries(manifest?.files ?? {})) if (next[rel] !== hash) digests.delete(keyOf(rel));
    manifest = { stamp: stampOf(read.st), trusted: statTrusted(read.st, now, SETTLE_MS), files: next };
    return next;
  };
  /**
   * The hash the editor names for a project path: by the name it was written under, or (a disk that ignores case lets
   * Vite name a file in another case, and finds its variant so too) by the one name that matches it ignoring case,
   * while both names open the same file, or neither opens anything (the file named is gone). On a disk that tells case
   * apart, the other name is another file.
   */
  const hashFor = (files: Record<string, string>, rel: string, abs: string): string | null => {
    const hashOf = (path: string) => (typeof files[path] === 'string' && files[path] ? files[path] : null);
    const named = hashOf(rel);
    if (named || !manifest || manifest.files !== files) return named;
    if (!manifest.folded) {
      const folded = new Map<string, string | null>();
      for (const path of Object.keys(files)) folded.set(path.toLowerCase(), folded.has(path.toLowerCase()) ? null : path);
      manifest.folded = folded;
    }
    const path = manifest.folded.get(rel.toLowerCase());
    if (!path) return null;
    const asked = handleStat(abs);
    const other = handleStat(join(dir, ...path.split('/')));
    if (asked === 'missing' && other === 'missing') return hashOf(path);
    if (typeof asked === 'string' || typeof other === 'string' || asked.dev !== other.dev || asked.ino !== other.ino) return null;
    return hashOf(path);
  };
  return {
    /**
     * Does the project file differ from what the editor generated for it? One that is gone, or unreadable, does. One
     * the editor names no hash for (a page it is removing) is never shadowed: its variant stands in only where nothing
     * is at the path yet (a file a publication is adding, its variant landing first).
     */
    editedOutside(rel: string): boolean {
      const abs = join(dir, ...rel.split('/'));
      const want = hashFor(expected(), rel, abs);
      if (!want) return !nothingAt(abs);
      const key = keyOf(rel);
      const kept = digests.get(key);
      if (kept) {
        digests.delete(key);
        const now = Date.now();
        const st = handleStat(abs);
        if (st === 'missing' || st === 'failed') return true;
        if (stampOf(st) === kept.stamp && statTrusted(st, now, SETTLE_MS)) {
          digests.set(key, kept);
          return kept.hash !== want;
        }
      }
      const started = Date.now();
      const read = readSettled(abs);
      // Never shadowed by the variant: Vite reads the file as it is, or finds it gone, as the exported site would.
      if (typeof read === 'string') return true;
      count?.('outsideHashes');
      count?.('outsideHashedBytes', read.bytes.length);
      const hash = createHash('sha256').update(read.bytes).digest('hex');
      if (statTrusted(read.st, started, SETTLE_MS)) {
        digests.set(key, { stamp: stampOf(read.st), hash });
        if (digests.size > DIGESTS_KEPT) digests.delete(digests.keys().next().value!);
      }
      return hash !== want;
    },
    /** The watcher saw the project file change, go or come: its digest is let go of. */
    forget(rel: string) {
      digests.delete(keyOf(rel));
    }
  };
}

/** The virtual module that starts a component preview, followed by its key and ".js". */
const PREVIEW_ENTRY = 'virtual:siteorigin-component-preview/';

/** The page a component preview is shown on: nothing but the module that mounts it. */
export function previewDocument(key: string, lang: string, dir: 'ltr' | 'rtl' = 'ltr'): string {
  // Marked as running scripts, as the site's layout marks a page that runs them, so a state's hidden content stays hidden.
  // Laid out at its frame's whole width from the start, as the site's pages are in the editor (#4138). In the editor's
  // own frames it starts in Edit before the component is drawn (EDIT_HOLD_JS), so a container of its design that moves
  // with the scroll (#5379) never paints moved before the bridge arrives.
  return `<!doctype html>
<html lang="${lang}" dir="${dir}" class="so-js">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<meta name="robots" content="noindex" />
		<title>Component preview</title>
		<script>${HIDE_FRAME_SCROLLBAR_JS}</script>
		<script>${EDIT_HOLD_JS}</script>
	</head>
	<body>
		<script type="module" src="/@id/${PREVIEW_ENTRY}${key}.js"></script>
	</body>
</html>
`;
}

/**
 * The module that starts a component preview: the site's tokens and base styles, the preview's component styles and
 * the site's Custom CSS, then the preview mounted on its own, then the bridge, which reports ready only once the component is on the page
 * (or failed to get there, with the reason). Form sends are held from the start, as on a page (issue #193). A site
 * stylesheet the preview has its own copy of (`own`: one made from an earlier revision, #3466) comes from that copy.
 * With `surround` (Component Studio opened from a placement, #4533), the page's surface goes on the body before the
 * component is mounted, and what the element around the placement hands down goes on the preview's `main` as it is.
 */
export function previewEntry(
  key: string,
  url: (rel: string) => string,
  own: (rel: string) => boolean = () => false,
  surround?: PreviewSurround
): string {
  const site = (rel: string) => (own(rel) ? url(rel) : `/${rel}`);
  // The page styles only where the preview has its own (a saved version's page, #4062), as the site's layout loads them.
  const page = own(PREVIEW_PAGE_STYLES) ? [url(PREVIEW_PAGE_STYLES)] : [];
  const styles = [...PREVIEW_PROJECT_STYLES.map(site), url(PREVIEW_COMPONENT_STYLES), ...page, site(PREVIEW_SITE_STYLES)];
  const around = previewSurround(surround);
  // Each value is handed to the CSSOM, which leaves out one it cannot read: never written into a stylesheet. Each is set
  // as important: they are what the page computed, its own rules (Custom CSS's body background, an important main
  // rule) already counted, so a rule the preview loads never shows through them.
  const setAround = around
    ? `
// The surroundings of the placement Component Studio was opened from: its page's surface, and its parent's type and
// custom properties.
const surround = ${JSON.stringify(around)};
const setAll = (el, decls) => {
	for (const [name, value] of Object.entries(decls || {})) el.style.setProperty(name, value, 'important');
};
setAll(document.body, surround.surface);
`
    : '';
  const handDown = around
    ? `
	{
		const main = document.getElementById('main') || document.body;
		setAll(main, surround.vars);
		setAll(main, surround.text);
	}`
    : '';
  return `// SiteOrigin Studio's isolated component preview. Editor-only: never part of the website.
${styles.map((s) => `import ${JSON.stringify(s)};`).join('\n')}
import { flushSync, mount } from 'svelte';
${setAround}
if (!window.__siteoriginBridge && !window.__siteoriginHold) {
	window.__siteoriginHold = (e) => (e.preventDefault(), e.stopImmediatePropagation());
	document.addEventListener('submit', window.__siteoriginHold, true);
}
const preview = { key: ${JSON.stringify(key)}, mounted: false };
try {
	const { default: Preview } = await import(${JSON.stringify(url(PREVIEW_MODULE))});
	mount(Preview, { target: document.body });${handDown}
	flushSync();
	// A code component that throws shows its note in its place (renderErrorBoundary), a moment after the throw: the
	// preview did not get on the page then, as when the throw reached here.
	await new Promise((resolve) => setTimeout(resolve));
	const failed = document.querySelector('[data-so-render-error]');
	if (failed) {
		preview.error = (failed.getAttribute('data-so-render-error') || 'Something went wrong.').slice(0, 2000);
		// The rest is on the page, the part that threw showing its note in its place.
		preview.noted = true;
	} else preview.mounted = true;
} catch (e) {
	preview.error = String((e && e.message) || e).slice(0, 2000);
}
window.__siteoriginPreview = preview;
await import('virtual:siteorigin-bridge');
`;
}

/** SvelteKit's generated client app (its hooks among the rest), from the project's folder, as Vite names it. */
const KIT_CLIENT_APP = /^\.svelte-kit\/generated\/(?:(?:dev|build)\/)?client(?:-optimized)?\/app\.js$/;

/**
 * The preview's client hook for errors, added to SvelteKit's generated client app: whatever the site's own hook
 * returns (or SvelteKit's default), an error thrown while the page rendered in the browser also keeps its own
 * message, as `soRenderError`, which SvelteKit otherwise replaces with "Internal Error" before any boundary sees it.
 * A code placement's note shows it and the bridge reports it (#1526). The server's half is the generated server
 * hook's `handleError` (see generateServerHook).
 */
export function withRenderErrors(code: string): string {
  return `${code}
// SiteOrigin Studio's preview: an error thrown while the page rendered keeps its own message for the editor to say.
{
	const own = hooks.handleError;
	const keep = (input, body) => {
		if (input.kind !== 'unknown') return body;
		const e = input.error;
		return { ...(body && typeof body === 'object' ? body : {}), soRenderError: String((e && e.message) || e).slice(0, 2000) };
	};
	hooks.handleError = (input) => {
		const body = own(input);
		return body && typeof body.then === 'function' ? body.then((b) => keep(input, b)) : keep(input, body);
	};
}
`;
}

type Middleware = (
  req: { url?: string; method?: string; headers?: Record<string, string | string[] | undefined> },
  res: { statusCode: number; setHeader(k: string, v: string): unknown; end(body?: string | Buffer): unknown },
  next: (e?: unknown) => void
) => void;
/** What the plugin uses of a Vite module graph: modules by ID, and dropping one's transformed code. */
type ModuleGraph = { idToModuleMap?: Map<string, object>; invalidateModule(mod: object): void };
/** Vite's own resolution, from a plugin's resolveId. */
type Resolve = (id: string, importer?: string, options?: object) => Promise<{ id: string } | null>;
/** Vite's client as SvelteKit puts it in its own error page in development (kit's static_error_page). */
const VITE_CLIENT_TAG = '<script type="module" src="/@vite/client"></script>';
const OVERLAY_WATCH_TAG = `<script>${VITE_OVERLAY_WATCH_JS}</script>`;
/** What watchErrorPages uses of Node's response. */
type ErrorPageResponse = {
  statusCode?: number;
  getHeader(name: string): unknown;
  removeHeader(name: string): void;
  writeHead(...args: unknown[]): unknown;
  write(...args: unknown[]): unknown;
  end(...args: unknown[]): unknown;
  flushHeaders(): unknown;
};

/**
 * SvelteKit's own error page, the one it answers with when a page or the site's layout cannot even be loaded (kit's
 * static_error_page, before the site's server hook runs or after), has no layout to carry the watch for Vite's overlay
 * that the site's pages do (VITE_OVERLAY_WATCH_JS, #4509), and is made from src/error.html, which the preview cannot
 * swap for a variant: it is given the watch here, ahead of Vite's client. The status line waits for the body's first
 * piece, the only one looked at (SvelteKit's page is one), and every other answer goes on exactly as it is written.
 */
export function watchErrorPages(req: { method?: string }, res: ErrorPageResponse, next: () => void): void {
  if (req.method !== 'GET') return next();
  const { writeHead, write, end, flushHeaders } = res;
  let head: unknown[] | null = null;
  let seen = false;
  /** The status line held back goes out as it was given, and from now on everything passes straight through. */
  const release = () => {
    seen = true;
    if (head) writeHead.apply(res, head);
    head = null;
  };
  const first = (chunk: unknown) => {
    if (seen) return chunk;
    // Given to writeHead alone, as SvelteKit gives it, or set on the response and sent with the body.
    const status = head ? (head.length === 1 ? Number(head[0]) : 0) : (res.statusCode ?? 0);
    let out = chunk;
    if (
      status >= 400 &&
      chunk instanceof Uint8Array &&
      String(res.getHeader('content-type') ?? '').startsWith('text/html') &&
      !res.getHeader('content-encoding')
    ) {
      // Looked at and put together as bytes: a character split across this piece and the next stays whole.
      const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      const at = bytes.indexOf(VITE_CLIENT_TAG);
      if (at >= 0 && !bytes.includes('__siteoriginBuildError')) {
        out = Buffer.concat([bytes.subarray(0, at), Buffer.from(OVERLAY_WATCH_TAG), bytes.subarray(at)]);
        res.removeHeader('content-length');
      }
    }
    release();
    return out;
  };
  // Left in place, never put back: a middleware below that wraps these in turn keeps its own.
  Object.assign(res, {
    writeHead: (...args: unknown[]) => {
      if (seen) writeHead.apply(res, args);
      else head = args;
      return res;
    },
    write: (chunk: unknown, ...rest: unknown[]) => write.call(res, first(chunk), ...rest),
    end: (chunk?: unknown, ...rest: unknown[]) => end.call(res, first(chunk), ...rest),
    flushHeaders: () => {
      release();
      return flushHeaders.call(res);
    }
  });
  next();
}

type PreviewServer = {
  middlewares: { use(fn: Middleware): unknown };
  transformIndexHtml(url: string, html: string): Promise<string>;
  environments?: Record<string, { moduleGraph?: ModuleGraph } | undefined>;
  moduleGraph?: ModuleGraph;
};

/**
 * The preview a request of its page's modules belongs to (a file of its folder, or its entry), by key; else null.
 * Read as Vite reads the address (decoded, with repeated slashes and dot segments resolved), so no other spelling of
 * it gets past.
 */
export function previewModuleKey(url: string | undefined, dirs: string[] = []): string | null {
  let path = (url ?? '').split(/[?#]/)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    // Vite cannot read it either.
  }
  path = posix.normalize(path.replace(/\\/g, '/'));
  // A file of a preview's folder however it is reached: from the root, or by its whole path wrapped as /@id/ or /@fs/.
  const inner = path.replace(/^\/@(?:id|fs)\/(?:__x00__)?/, '/').replace(/^\/([A-Za-z]:\/)/, '$1');
  const wrapped = inner !== path ? isolatedPreviewPath(dirs, inner, ISOLATED_DIR, PREVIEW_KEY) : null;
  if (wrapped) return wrapped.key;
  const m =
    /^\/\.siteorigin\/cache\/dev\/isolated\/([^/]+)\//i.exec(path) ??
    /^\/@id\/(?:__x00__|\0)?virtual:siteorigin-component-preview\/([^/]+)\.js$/.exec(path);
  return m && PREVIEW_KEY.test(m[1]) ? m[1] : null;
}

/** The surroundings a preview's editor recorded beside it (Component Studio opened from a placement), checked again. */
function previewSurroundFile(file: string | null): PreviewSurround | undefined {
  try {
    // Quoting can make the file longer than the text it holds, never four times longer. Only a file is read: anything
    // else put there (a pipe) could hold the preview server waiting.
    const stat = file ? statSync(file) : null;
    if (!file || !stat?.isFile() || stat.size > 4 * SURROUND_MAX_CHARS) return undefined;
    return previewSurround(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return undefined;
  }
}

/**
 * The saved media file a request asks for (#4062), as the preview it belongs to and the file's path inside that
 * preview's folder: a request sent by the page of a prepared preview (its Referer is the preview's page, or a module of
 * it) for a file of the site at the root, which the preview may keep the saved bytes of (PREVIEW_MEDIA_DIR). The
 * address alone never says which preview asked. Null for any other request.
 */
export function savedMediaRequest(
  url: string | undefined,
  referer: string | undefined,
  dirs: string[] = []
): { key: string; rel: string } | null {
  if (!url || !referer) return null;
  let from: string;
  try {
    from = new URL(referer).pathname;
  } catch {
    return null;
  }
  const key = previewKeyOf(from) ?? previewModuleKey(from, dirs);
  if (!key) return null;
  let path = url.split(/[?#]/)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (!path.startsWith('/') || /[\\\0]/.test(path)) return null;
  const parts = path.slice(1).split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return { key, rel: [PREVIEW_MEDIA_DIR, 'static', ...parts].join('/') };
}

/** The language a preview's page is in: the site's, as its editor recorded it beside the preview. */
function previewLanguage(meta: string | null): { lang: string; dir: 'ltr' | 'rtl' } {
  try {
    if (!meta || statSync(meta).size > 4096) return { lang: 'en', dir: 'ltr' };
    const { lang, dir } = JSON.parse(readFileSync(meta, 'utf8')) as { lang?: unknown; dir?: unknown };
    const code = typeof lang === 'string' && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(lang) ? lang : 'en';
    return { lang: code, dir: dir === 'rtl' ? 'rtl' : 'ltr' };
  } catch {
    return { lang: 'en', dir: 'ltr' };
  }
}

/**
 * The benchmark's marks of component previews (scripts/perf: the studioEdit scenario), given only while marks are on:
 * a preview's page asked for and answered, and each file of a preview read for Vite to compile.
 */
export interface PreviewMarks {
  pageAsked(): void;
  pageAnswered(): void;
  moduleLoaded(): void;
}

export function devPlugin(dir: string, count?: DevCount, marks?: PreviewMarks, startView: ShopView = 'samples') {
  let shopView: ShopView = startView;
  const devRoot = join(dir, '.siteorigin', 'cache', 'dev');
  const clean = cleanFiles(dir, count);
  // Switching a page from plain HTML to interactive removes its generated +page.js. Until SvelteKit
  // refreshes its route table, both the server and the browser can still import that module. In the
  // editor both kinds of page hydrate, so a stale import can keep the same preview options.
  const retiredOptions = (rel: string) =>
    rel.startsWith('src/routes/') &&
    rel.endsWith('/+page.js') &&
    nothingAt(join(dir, rel)) &&
    existsSync(join(devRoot, rel.slice(0, -3) + '.svelte'));
  const isolatedRoot = join(devRoot, ISOLATED_DIR);
  const VIRTUAL = 'virtual:siteorigin-bridge';
  // Vite names modules by real path, so a project opened through a link is matched by both names.
  const names = [dir];
  try {
    const real = realpathSync.native(dir);
    if (real !== dir) names.push(real);
  } catch {
    // The folder is checked again when Vite starts; keep the name it was opened by.
  }
  /**
   * The real folder of a prepared preview, only while it and every folder between it and the project are real
   * folders: a link anywhere on the way (to elsewhere, or to the editor's other data in the project) serves nothing.
   */
  const previewFolder = (key: string): string | null => {
    if (!PREVIEW_KEY.test(key)) return null;
    try {
      const folder = join(realpathSync.native(dir), '.siteorigin', 'cache', 'dev', ISOLATED_DIR, key);
      return realpathSync.native(join(isolatedRoot, key)) === folder ? folder : null;
    } catch {
      return null;
    }
  };
  /** A file of a prepared preview, only while it is really inside that preview's folder (no link out of it). */
  const previewFile = (key: string, rel: string): string | null => {
    const folder = previewFolder(key);
    if (!folder || rel.split('/').some((seg) => seg === '..' || seg === '.' || seg === '')) return null;
    const file = join(folder, ...rel.split('/'));
    return existsSync(file) && realFileInside(folder, file) ? file : null;
  };
  /** The address the preview server gives a file of a prepared preview: from the project root, as Vite names it. */
  const previewUrl = (key: string) => (rel: string) =>
    '/' +
    relative(dir, join(isolatedRoot, key, ...rel.split('/')))
      .split(sep)
      .join('/');
  /** Vite's module IDs use forward slashes on every platform. */
  const viteId = (file: string) => file.split(sep).join('/');
  return {
    name: 'siteorigin-editor-instrumentation',
    enforce: 'pre' as const,
    configureServer(server: PreviewServer) {
      // The site's language and direction live in src/app.html, and the open page takes them in place: no reload for them.
      keepPageThroughAppTemplate(
        server as unknown as TemplateServer,
        names.map((name) => join(name, 'src', 'app.html'))
      );
      /**
       * Drop what Vite keeps of the modules of previews that were released (their transformed code, sample values
       * and all), so showing one preview after another does not keep every earlier one in memory.
       */
      const forgetReleased = () => {
        const graphs = Object.values(server.environments ?? {}).flatMap((env) => (env?.moduleGraph ? [env.moduleGraph] : []));
        if (!graphs.length && server.moduleGraph) graphs.push(server.moduleGraph);
        const gone = new Map<string, boolean>();
        const released = (key: string) => gone.get(key) ?? (gone.set(key, !previewFolder(key)), gone.get(key)!);
        for (const graph of graphs) {
          for (const [id, mod] of graph.idToModuleMap ?? []) {
            if (forgotten.has(mod)) continue;
            const key = isolatedPreviewPath(names, id, ISOLATED_DIR, PREVIEW_KEY)?.key ?? previewModuleKey(`/@id/${id.replace(/^\0/, '')}`);
            if (key && released(key)) {
              forgotten.add(mod);
              try {
                graph.invalidateModule(mod);
              } catch {
                // Only memory is at stake.
              }
            }
          }
        }
      };
      /** Modules already dropped: a key is never used again, so they are never looked at twice. */
      const forgotten = new WeakSet<object>();
      // Ahead of SvelteKit's pages, to see its own error page as it is written (#4509).
      server.middlewares.use(watchErrorPages as unknown as Middleware);
      // Registered ahead of Vite's own middleware and SvelteKit's pages: the address is never a page of the site.
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          if (!previewKeyOf(req.url)) return next();
          // A form a component submits to its preview's own address stops here, never reaching the site's server, and
          // "no content" leaves the component on screen.
          res.statusCode = 204;
          res.end();
          return;
        }
        // A saved version's page asks for an image or a font it showed (#4062): answered with the saved bytes its view
        // keeps, never stored by the browser, so the canvas, asking for the same address, still gets the project's
        // file. Any other file such a page asks for is the project's, as for every preview.
        const referer = req.headers?.referer;
        const media = savedMediaRequest(req.url, typeof referer === 'string' ? referer : undefined, names);
        const mediaFile = media && previewFile(media.key, media.rel);
        if (mediaFile) {
          // Only a file the view keeps: a folder of them, or one gone as the preview is let go of, is the project's to answer.
          fsp
            .stat(mediaFile)
            .then((st) => (st.isFile() ? fsp.readFile(mediaFile) : null))
            .then(
              (bytes) => {
                if (!bytes) return next();
                res.statusCode = 200;
                res.setHeader('Cache-Control', 'no-store');
                res.setHeader('Content-Type', RAW_TYPES[extname(mediaFile).toLowerCase()] ?? 'application/octet-stream');
                res.setHeader('Content-Length', String(bytes.length));
                res.end(req.method === 'HEAD' ? undefined : bytes);
              },
              () => next()
            );
          return;
        }
        // A module of a released preview is gone, even where Vite still holds what it made of it.
        const moduleKey = previewModuleKey(req.url, names);
        if (moduleKey) {
          if (previewFolder(moduleKey)) return next();
          res.statusCode = 404;
          res.setHeader('Cache-Control', 'no-store');
          res.end();
          return;
        }
        const key = previewKeyOf(req.url);
        if (!key) return next();
        res.setHeader('Cache-Control', 'no-store');
        if (!previewFile(key, PREVIEW_MODULE)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('This component preview is no longer available.');
          return;
        }
        marks?.pageAsked();
        forgetReleased();
        const { lang, dir } = previewLanguage(previewFile(key, PREVIEW_META));
        server.transformIndexHtml(req.url!, previewDocument(key, lang, dir)).then((html) => {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(req.method === 'HEAD' ? undefined : html);
          marks?.pageAnswered();
        }, next);
      });
    },
    async resolveId(this: unknown, id: string, importer?: string, options?: object) {
      // Give a missing module its file id too. Otherwise Vite can cache the unresolved URL and
      // miss later file changes when the page goes back to plain HTML. SvelteKit's generated client nodes
      // import the same options by a relative path until their own files are rewritten.
      if (id.includes('/+page.js') && wholeModuleId(id)) {
        const file = id.startsWith('/src/routes/')
          ? viteId(names.at(-1)!) + id
          : id.startsWith('../') && importer?.includes(PREVIEW_CLIENT_DIRECTORY + 'nodes/')
            ? posix.join(posix.dirname(importer), id)
            : null;
        const rel = file && projectSrcPath(names, file);
        if (rel && retiredOptions(rel)) return file;
      }
      if (id === VIRTUAL) return '\0' + VIRTUAL + '.js';
      if (id.startsWith(PREVIEW_ENTRY)) {
        const key = id.slice(PREVIEW_ENTRY.length).replace(/\.js$/, '');
        return PREVIEW_KEY.test(key) ? '\0' + PREVIEW_ENTRY + key + '.js' : null;
      }
      // An import made by a preview's own files (relative, or through #lib, which Vite resolves to a project path):
      // a file the preview has its own copy of comes from that copy, so its pieces fit each other. Anything
      // else (a helper a code component imports) is resolved by Vite as the project's own copy of the importing file
      // would import it, as on a page.
      const from = importer ? isolatedPreviewPath(names, importer, ISOLATED_DIR, PREVIEW_KEY) : null;
      if (!from) return null;
      const q = id.indexOf('?');
      const query = q < 0 ? '' : id.slice(q);
      /** The preview's own copy of a project source path, when it has one. */
      const ownCopy = (rel: string | null) => {
        const own = rel?.startsWith('src/') ? previewFile(from.key, rel) : null;
        return own && statSync(own).isFile() ? viteId(own) : null;
      };
      const path = q < 0 ? id : id.slice(0, q);
      // A file read as text, an address or a worker is checked against what the server may read before any plugin
      // serves it, which the editor's cache never is: those come from the project.
      const fromCopy = !/[?&](?:raw|url|inline|worker|sharedworker)\b/.test(query);
      const exact = fromCopy
        ? ownCopy(
            path.startsWith('./') || path.startsWith('../')
              ? posix.normalize(posix.join(posix.dirname(from.rel), path))
              : projectSrcPath(names, path)
          )
        : null;
      if (exact) return exact + query;
      const resolve = (this as { resolve?: Resolve } | undefined)?.resolve;
      if (typeof resolve !== 'function') return null;
      // As Vite finds it from where it is imported (a path without its extension, a folder's index): kept when that
      // is a file of this preview, or of the project that the preview has its own copy of.
      const here = fromCopy ? await resolve.call(this, id, importer, { ...options, skipSelf: true }) : null;
      if (here) {
        const found = here.id.split('?')[0];
        const inside = isolatedPreviewPath(names, found, ISOLATED_DIR, PREVIEW_KEY);
        if (inside?.key === from.key) return here;
        const copy = ownCopy(projectSrcPath(names, found));
        if (copy) return copy + query;
        // A package, or anything else that is neither the preview's nor the project's source, is the same from anywhere.
        if (!inside && !projectSrcPath(names, found) && !found.includes('/.siteorigin/')) return here;
      }
      if (!from.rel.startsWith('src/')) return null;
      return resolve.call(this, id, viteId(join(dir, ...from.rel.split('/'))), { ...options, skipSelf: true });
    },
    transform(code: string, id: string) {
      const file = id.split('?')[0];
      // Only the project's own: a file of the same name anywhere else (in src/, or another folder) is left as it is.
      const own = names.some((name) => {
        const root = viteId(name).replace(/\/+$/, '') + '/';
        const inside = process.platform === 'win32' ? file.toLowerCase().startsWith(root.toLowerCase()) : file.startsWith(root);
        return inside && KIT_CLIENT_APP.test(file.slice(root.length));
      });
      if (!own || !/\bexport const hooks\b/.test(code)) return null;
      return { code: withRenderErrors(code), map: null };
    },
    load(id: string) {
      if (id === '\0' + VIRTUAL + '.js') return bridgeSource;
      if (id.startsWith('\0' + PREVIEW_ENTRY)) {
        const key = id.slice(PREVIEW_ENTRY.length + 1).replace(/\.js$/, '');
        return PREVIEW_KEY.test(key)
          ? previewEntry(
              key,
              previewUrl(key),
              (rel) => previewFile(key, rel) !== null,
              previewSurroundFile(previewFile(key, PREVIEW_SURROUND))
            )
          : null;
      }
      // A file of a prepared preview, which the preview server would otherwise never read from the editor's cache.
      // Its files never change under the same name, so a reload stamp still names the same file; anything derived
      // from one (a component's stylesheet) goes to the plugin that serves it.
      const isolated = isolatedPreviewPath(names, id, ISOLATED_DIR, PREVIEW_KEY);
      if (isolated) {
        if (!plainModuleId(id)) return null;
        const file = previewFile(isolated.key, isolated.rel);
        if (!file) throw new Error('This component preview is no longer available.');
        marks?.moduleLoaded();
        return readFileSync(file, 'utf8');
      }
      // Only the module itself is replaced. A request for something derived from the file (a component's stylesheet
      // above all) goes to the plugin that serves it: handed the variant, the whole component source became the
      // stylesheet, and SvelteKit's server-rendered page parsed it as markup.
      if (!wholeModuleId(id)) return null;
      const rel = projectSrcPath(names, id);
      if (!rel) return null;
      const variant = join(devRoot, ...rel.split('/'));
      if (!existsSync(variant)) return retiredOptions(rel) ? HYDRATED_PAGE_JS : null;
      // Only a file really inside the cache (no link out of it) is ever served in place of the project's.
      if (!realFileInside(devRoot, variant) || !realFileInside(dir, variant)) return null;
      // A generated file edited outside the app is shown as edited, not as the editor's instrumented copy.
      if (clean.editedOutside(rel)) return null;
      const source = readFileSync(variant, 'utf8');
      // Visitors' view of a site with no store (#6474): the website's own shop connection, with no samples, so every
      // shop component shows what visitors see. Never for a site with a store, whose editor copy differs only in
      // what it shows where the store cannot be read or nothing is chosen.
      if (shopView === 'visitors' && rel === SHOP_CONNECTION_PATH && STORELESS.test(source) && existsSync(join(dir, rel))) return null;
      return source;
    },
    /** Which shop the editor's pages show (shared/shop-view.ts): true when that changed what the connection module is. */
    setShopView(view: ShopView): boolean {
      if (view === shopView) return false;
      shopView = view;
      return true;
    },
    /** Told of each file the watcher saw added, changed or removed (once a held publication lets it through). */
    watchChange(id: string) {
      const rel = projectSrcPath(names, id);
      if (rel) clean.forget(rel);
    }
  };
}
