/**
 * Maintenance answered with HTTP 503 (#2617). A held website (generator/holding.ts) shows visitors its holding page,
 * but a page that answers 200 at every address tells search engines the site now is that page. Where code runs in
 * front of the site's files (shared/site-visibility.ts answersUnavailable), every address answers 503 with Retry-After
 * and the holding page instead, so search engines keep the site's listings and come back later:
 *
 * - A Node.js server (SvelteKit's adapter-node): its server code reaches its settings through one module the adapter
 *   writes at the top of its folder, `adapter-node.js` (the request handler, and the tables of files it serves before
 *   any SvelteKit hook runs). That module is kept under another name and replaced by one that serves only the holding
 *   page's own files and answers everything else itself, so `node index.js` and `handler.js` alike answer 503, with or
 *   without a server hook of the project's own, and none of the site's own server code runs.
 * - A Cloudflare Worker (adapter-cloudflare): its entry module is replaced by one that answers the same without the
 *   site's server code, and its settings say the Worker runs before its static assets (`run_worker_first`), which would
 *   otherwise be sent as they are.
 *
 * The answer's page is the built not-found page, the holding page with every address it uses made one from the root,
 * so it shows the same at any address. The files it loads still answer as usual: SvelteKit's own hashed files
 * (`<appDir>/immutable/`), and the site's own files the page or its styles use (its logo, icons, fonts), with
 * robots.txt, which search engines are asked to keep reading. Every other file of the site answers 503 too.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { MAINTENANCE_RETRY_AFTER } from '@shared/site-visibility';
import { HOLDING_PAGE_CLASS } from '@generator/holding';

/** The headers every Maintenance answer carries. */
export const MAINTENANCE_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'text/html; charset=utf-8',
  'retry-after': String(MAINTENANCE_RETRY_AFTER),
  'cache-control': 'no-store'
};

/** What the adapter's own module is kept as, beside the one that takes its place. */
export const NODE_SITE_MODULE = 'adapter-node-site.js';

const MAINTENANCE_NOTE = '// Written by SiteOrigin Builder: Maintenance is on, so every address answers HTTP 503 with the holding page.\n';

/** Whether the holding page is in `html`: an element with its class among its classes. */
export const isHoldingHtml = (html: string | null | undefined): boolean => !!html && new RegExp(`<[a-z][^>]*\\sclass=(["'])(?:[^"']*\\s)?${HOLDING_PAGE_CLASS}(?:\\s[^"']*)?\\1`, 'i').test(html);

/** A Retry-After value as HTTP writes it: a delay in seconds, or a date (IMF-fixdate). */
const RETRY_AFTER = /^(\d+|[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT)$/;
/** How long the export waits for its own server's answer to each Maintenance request. */
const PROBE_MS = 10_000;

/**
 * What is wrong with an answer that should be Maintenance's (null when it is one): HTTP 503, a Retry-After, and the
 * holding page. `body` is read only when the rest holds; null skips it (a HEAD request's answer).
 */
export async function maintenanceAnswerProblem(res: { status: number; headers: { get(name: string): string | null } }, body: (() => Promise<string>) | null): Promise<string | null> {
  if (res.status !== 503) return `HTTP ${res.status}`;
  if (!RETRY_AFTER.test(res.headers.get('retry-after')?.trim() ?? '')) return 'HTTP 503 without Retry-After';
  if ((res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'text/html') return 'HTTP 503 without a page';
  if (body && !isHoldingHtml(await body().catch(() => ''))) return 'HTTP 503 without the holding page';
  return null;
}

/**
 * The first of the website's home page and an address it does not have, served at `siteRoot` (its origin and base
 * path), that does not answer as Maintenance does, with what it answered instead; null when both do.
 */
export async function unansweredMaintenance(siteRoot: string, signal?: AbortSignal, get: typeof fetch = fetch): Promise<{ path: string; answer: string } | null> {
  for (const path of ['/', `/siteorigin-check-${randomBytes(6).toString('hex')}/`]) {
    const url = siteRoot + path;
    let problem: string | null;
    try {
      const res = await get(url, { redirect: 'manual', headers: { 'cache-control': 'no-cache' }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)]) : AbortSignal.timeout(PROBE_MS) });
      try {
        problem = await maintenanceAnswerProblem(res, () => res.text());
      } finally {
        void res.body?.cancel().catch(() => undefined);
      }
    } catch {
      if (signal?.aborted) return null;
      problem = 'no answer';
    }
    if (problem) return { path: new URL(url).pathname, answer: problem };
  }
  return null;
}

const ATTRIBUTE = /\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
/** An HTML start tag, whose quoted values may hold `>`. */
const TAG = /<([a-z][^\s/>]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/gi;
/** A script or style element, whose text is no markup. */
const RAW_TEXT = /(<(script|style)\b(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)(<\/\2\s*>)/gi;
/** The kinds of `<link>` a page loads for itself: never a link to another page (canonical, alternate). */
const LOADED_LINKS = new Set(['stylesheet', 'icon', 'shortcut', 'apple-touch-icon', 'apple-touch-icon-precomposed', 'mask-icon', 'manifest', 'preload', 'modulepreload']);
const decodeEntities = (s: string) => s.replace(/&(amp|quot|#39|#x27|lt|gt);/g, (_, e: string) => ({ amp: '&', quot: '"', '#39': "'", '#x27': "'", lt: '<', gt: '>' })[e] ?? _);

/** A srcset's candidates, each its address and its descriptors, read as a browser reads them (an address may hold commas). */
function srcsetCandidates(v: string): Array<{ url: string; rest: string }> {
  const out: Array<{ url: string; rest: string }> = [];
  let i = 0;
  while (i < v.length) {
    while (i < v.length && /[\s,]/.test(v[i])) i++;
    if (i >= v.length) break;
    let j = i;
    while (j < v.length && !/\s/.test(v[j])) j++;
    let url = v.slice(i, j);
    let rest = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
      i = j;
    } else {
      let k = j;
      while (k < v.length && v[k] !== ',') k++;
      rest = v.slice(j, k).trim();
      i = k + 1;
    }
    if (url) out.push({ url, rest });
  }
  return out;
}

/** A page in parts: its markup, and its script and style elements whole, whose text is no markup. */
function pageParts(html: string): Array<{ markup: string } | { open: string; script: boolean; text: string; close: string }> {
  const parts: Array<{ markup: string } | { open: string; script: boolean; text: string; close: string }> = [];
  let last = 0;
  for (const m of html.matchAll(RAW_TEXT)) {
    parts.push({ markup: html.slice(last, m.index) }, { open: m[1], script: m[2].toLowerCase() === 'script', text: m[3], close: m[4] });
    last = m.index + m[0].length;
  }
  parts.push({ markup: html.slice(last) });
  return parts;
}

/** Whether a script's text is SvelteKit's start script. */
const startScript = (text: string) => text.includes('__sveltekit_');

/** The addresses `html`'s tags load (stylesheets, icons, images, scripts, the web manifest), as written. */
export function loadedAddresses(html: string): string[] {
  const out: string[] = [];
  const tags: string[] = [];
  for (const part of pageParts(html)) {
    if ('markup' in part) tags.push(...[...part.markup.matchAll(TAG)].map((m) => m[0]));
    else {
      tags.push(part.open);
      // The start script's own imports, which load SvelteKit's files.
      if (part.script && startScript(part.text)) for (const [, , url] of part.text.matchAll(/\bimport\((["'])([^"'\s]+)\1\)/g)) out.push(url);
    }
  }
  for (const tag of tags) {
    const name = /^<([a-z][^\s/>]*)/i.exec(tag)![1].toLowerCase();
    if (!['link', 'img', 'script', 'source', 'video', 'audio', 'input'].includes(name)) continue;
    const attrs = new Map<string, string>();
    for (const m of tag.matchAll(ATTRIBUTE)) attrs.set(m[1].toLowerCase(), decodeEntities(m[2] ?? m[3] ?? m[4] ?? ''));
    if (name === 'link') {
      const rels = (attrs.get('rel') ?? '').toLowerCase().split(/\s+/);
      if (!rels.some((r) => LOADED_LINKS.has(r))) continue;
      if (attrs.get('href')) out.push(attrs.get('href')!);
      if (attrs.get('imagesrcset')) out.push(...srcsetCandidates(attrs.get('imagesrcset')!).map((c) => c.url));
      continue;
    }
    for (const a of ['src', 'poster']) if (attrs.get(a)) out.push(attrs.get(a)!);
    if (attrs.get('srcset')) out.push(...srcsetCandidates(attrs.get('srcset')!).map((c) => c.url));
  }
  return out;
}

/** The addresses a stylesheet loads (`url()` and `@import`), as written. */
function cssAddresses(css: string): string[] {
  const out: string[] = [];
  for (const [, , url] of css.matchAll(/url\(\s*(["']?)([^"')]+?)\1\s*\)/gi)) out.push(url);
  for (const [, , url] of css.matchAll(/@import\s+(["'])([^"']+)\1/gi)) out.push(url);
  return out;
}

const HOST = 'http://site.invalid';

/**
 * `html`, a page at the root of the base path, with every address relative to it made one from the root, so it reads
 * the same at any address: the generated server hook does this for the not-found page as it is built
 * (generator/runtime-files.ts publishNotFound), which a project's own hook may not. Only tags' addresses change, and
 * SvelteKit's start script: no other script's or style's text.
 */
export function rootAddressed(html: string, base: string): string {
  const from = `${HOST}${base}/`;
  const fix = (v: string) => {
    if (!v || /^([a-z][a-z0-9+.-]*:|\/|#|\?)/i.test(v)) return v;
    try {
      const url = new URL(v, from);
      return url.origin === HOST ? url.pathname + url.search + url.hash : v;
    } catch {
      return v;
    }
  };
  const fixSet = (v: string) =>
    srcsetCandidates(v)
      .map((c) => (c.rest ? `${fix(c.url)} ${c.rest}` : fix(c.url)))
      .join(', ');
  const fixTag = (tag: string) =>
    tag.replace(/(\s(href|src|poster|srcset|imagesrcset)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (_, pre: string, name: string, dq: string | undefined, sq: string | undefined) => {
      const q = dq === undefined ? "'" : '"';
      const v = dq ?? sq ?? '';
      return pre + q + (/srcset$/i.test(name) ? fixSet(v) : fix(v)) + q;
    });
  const fixStart = (text: string) =>
    text.replace(/\bimport\((["'])([^"'\s]+)\1\)/g, (_, q: string, v: string) => `import(${q}${fix(v)}${q})`).replace(/new URL\((["'])\.\.?(?:\/\.\.)*\1, location\)\.pathname\.slice\(0, -1\)/g, JSON.stringify(base));
  return pageParts(html)
    .map((part) => ('markup' in part ? part.markup.replace(TAG, fixTag) : fixTag(part.open) + (part.script && startScript(part.text) ? fixStart(part.text) : part.text) + part.close))
    .join('');
}

/**
 * The site's own files the holding page loads, relative to the site's base path: what its HTML (`html`, as served at
 * any address) and its stylesheets and web manifest use, and robots.txt and favicon.ico when the site has them. Each
 * is looked for in `roots` (the served folders at the base path) and kept only as a plain file, never a page.
 */
export async function holdingPageFiles(roots: readonly string[], base: string, html: string): Promise<string[]> {
  const found = new Set<string>();
  const fileAt = async (rel: string) => {
    for (const root of roots) if ((await fs.lstat(join(root, ...rel.split('/'))).catch(() => null))?.isFile()) return join(root, ...rel.split('/'));
    return null;
  };
  /** The file `address` names, read against `from` (an address under the base path), relative to the base path. */
  const relOf = (address: string, from: string): string | null => {
    if (address.startsWith('#') || /^(data|blob|javascript|mailto|tel):/i.test(address)) return null;
    let url: URL;
    try {
      url = new URL(address, HOST + from);
    } catch {
      return null;
    }
    if (url.origin !== HOST || !url.pathname.startsWith(`${base}/`)) return null;
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname.slice(base.length + 1));
    } catch {
      return null;
    }
    if (!rel || rel.endsWith('/') || rel.split('/').some((s) => s === '..' || s === '.' || s === '') || /\.html?$/i.test(rel)) return null;
    return rel;
  };
  const queue: Array<{ address: string; from: string }> = loadedAddresses(html).map((address) => ({ address, from: `${base}/` }));
  for (const rel of ['robots.txt', 'favicon.ico']) queue.push({ address: `${base}/${rel}`, from: `${base}/` });
  while (queue.length) {
    const { address, from } = queue.shift()!;
    const rel = relOf(address, from);
    if (rel === null || found.has(rel)) continue;
    const file = await fileAt(rel);
    if (!file) continue;
    found.add(rel);
    const at = `${base}/${rel}`;
    if (/\.css$/i.test(rel)) queue.push(...cssAddresses(await fs.readFile(file, 'utf8').catch(() => '')).map((a) => ({ address: a, from: at })));
    else if (/\.(webmanifest|json)$/i.test(rel) && /manifest/i.test(rel)) {
      try {
        const icons = (JSON.parse(await fs.readFile(file, 'utf8')) as { icons?: unknown }).icons;
        if (Array.isArray(icons)) for (const i of icons) if (i && typeof (i as { src?: unknown }).src === 'string') queue.push({ address: (i as { src: string }).src, from: at });
      } catch {
        // A manifest that cannot be read loads nothing.
      }
    }
  }
  return [...found].sort();
}

/** Why Maintenance could not be set up in a build: said to the author as the export's or the publish's stop. */
export class MaintenanceBuildError extends Error {}

const unexpected = (what: string) => new MaintenanceBuildError(`Maintenance is on, but the website’s ${what} is not built as SiteOrigin Builder expects, so it could not be set to answer HTTP 503, and nothing was delivered. Try again.`);

async function readText(file: string): Promise<string | null> {
  return fs.readFile(file, 'utf8').catch(() => null);
}

/** The holding page served at the not-found address of the folder at `pagesRoot`, required to be the holding page. */
async function notFoundHolding(pagesRoot: string, base: string, what: string): Promise<string> {
  const html = await readText(join(pagesRoot, '404.html'));
  if (!isHoldingHtml(html)) throw unexpected(what);
  return rootAddressed(html!, base);
}

/**
 * Make the Node.js server built in `out` (adapter-node's folder) answer Maintenance: its `adapter-node.js` is kept as
 * NODE_SITE_MODULE and replaced (see the top of this file). `base` is the site's base path ("" or "/sub"). Throws
 * MaintenanceBuildError when the build is not adapter-node's as expected.
 */
export async function answerMaintenanceOnNode(out: string, base: string): Promise<void> {
  const own = join(out, 'adapter-node.js');
  const text = await readText(own);
  // The settings module adapter-node writes once it is built: its server, its base and app paths, and its file tables.
  const named = ['export { server }', 'export const base', 'export const app_path', 'export const assets', 'export const prerendered_assets'];
  if (text === null || !named.every((n) => text.includes(n)) || text.startsWith(MAINTENANCE_NOTE)) throw unexpected('Node.js server');
  if (await fs.lstat(join(out, NODE_SITE_MODULE)).catch(() => null)) throw unexpected('Node.js server');
  const mount = base.split('/').filter(Boolean);
  const html = await notFoundHolding(join(out, 'prerendered', ...mount), base, 'Node.js server');
  const files = await holdingPageFiles([join(out, 'client', ...mount), join(out, 'prerendered', ...mount)], base, html);
  await fs.rename(own, join(out, NODE_SITE_MODULE));
  await fs.writeFile(own, nodeMaintenanceModule(html, files));
}

/** The module that takes adapter-node.js's place: its settings, with only the holding page's files and its own server. */
export function nodeMaintenanceModule(html: string, files: readonly string[]): string {
  return `${MAINTENANCE_NOTE}import * as site from './${NODE_SITE_MODULE}';

export * from './${NODE_SITE_MODULE}';

const PAGE = ${JSON.stringify(html)};
const HEADERS = ${JSON.stringify(MAINTENANCE_HEADERS)};
// The files the holding page loads, by the address each is served at, and SvelteKit's own hashed files.
const FILES = new Set(${JSON.stringify(files)}.map((file) => \`\${site.base}/\${file}\`));
// The app path carries the base path itself (\`shop/_app\` under /shop).
const IMMUTABLE = \`/\${site.app_path}/immutable/\`;
const kept = (address) => FILES.has(address) || address.startsWith(IMMUTABLE);
const only = (table) => ({ ...table, entries: (table?.entries ?? []).filter(([address]) => kept(address)), aliases: (table?.aliases ?? []).filter(([alias, address]) => kept(alias) && kept(address)) });

export const assets = only(site.assets);
export const prerendered_assets = only(site.prerendered_assets);

// Every other request is answered here: the site's own server code (its hooks, endpoints and pages) never starts.
export const server = {
	async init() {},
	async respond(request) {
		// Under a sub-path, the root's robots.txt is not the site's, and stays missing, as it is while the site is public.
		if (site.base && new URL(request.url).pathname === '/robots.txt') return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
		return new Response(request.method === 'HEAD' ? null : PAGE, { status: 503, headers: HEADERS });
	}
};
`;
}

/** Every plain file below `dir`, relative to it with forward slashes (none when it is missing). */
async function filesBelow(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(rel ? join(dir, rel) : dir, { withFileTypes: true }).catch(() => [])) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) out.push(r);
    }
  };
  await walk('');
  return out;
}

/** SvelteKit's app folder in the build of the project at `project` (`_app` unless its settings name another). */
export async function builtAppDir(project: string): Promise<string> {
  const client = join(project, '.svelte-kit', 'output', 'client');
  for (const e of await fs.readdir(client, { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory() && (await fs.lstat(join(client, e.name, 'version.json')).catch(() => null))?.isFile()) return e.name;
  }
  return '_app';
}

/**
 * Make the Cloudflare Worker built in `worker` (adapter-cloudflare's `.svelte-kit/cloudflare/worker/`) answer
 * Maintenance, with its assets in `assetsRoot` and the site under `base`: its entry is replaced, and its wrangler.json
 * runs the Worker before its assets. `appDir` is SvelteKit's app folder (`_app`, builtAppDir).
 * Throws MaintenanceBuildError when the build is not adapter-cloudflare's as expected.
 */
export async function answerMaintenanceOnWorker(worker: string, assetsRoot: string, base: string, appDir: string): Promise<void> {
  const entry = join(worker, 'index.js');
  const settingsFile = join(worker, 'wrangler.json');
  const text = await readText(entry);
  const raw = await readText(settingsFile);
  let settings: Record<string, unknown> | null = null;
  try {
    const v = raw === null ? null : (JSON.parse(raw) as unknown);
    if (v && typeof v === 'object' && !Array.isArray(v)) settings = v as Record<string, unknown>;
  } catch {
    // Said below.
  }
  if (text === null || text.startsWith(MAINTENANCE_NOTE) || !settings || settings.main !== 'index.js') throw unexpected('Cloudflare Worker');
  const assets = settings.assets && typeof settings.assets === 'object' && !Array.isArray(settings.assets) ? (settings.assets as Record<string, unknown>) : {};
  const binding = typeof assets.binding === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(assets.binding) ? assets.binding : 'ASSETS';
  const mount = base.split('/').filter(Boolean);
  const pages = join(assetsRoot, ...mount);
  const html = await notFoundHolding(pages, base, 'Cloudflare Worker');
  // The holding page's files, and SvelteKit's own as this build has them: no other address reaches the assets, so one
  // this version lacks is never answered by the assets' own not-found handling.
  const files = [...(await holdingPageFiles([pages], base, html)), ...(await filesBelow(join(pages, ...appDir.split('/'), 'immutable'))).map((f) => `${appDir}/immutable/${f}`)];
  // The site's own server code never runs while it answers: only the new entry goes, with its settings.
  for (const e of await fs.readdir(worker)) if (e !== 'index.js' && e !== 'wrangler.json' && !/^\.dev\.vars(\..*)?$/i.test(e)) await fs.rm(join(worker, e), { recursive: true, force: true });
  await fs.writeFile(entry, workerMaintenanceModule(html, [...new Set(files)].sort(), base, binding));
  const written = `${settingsFile}.siteorigin-${process.pid}`;
  await fs.writeFile(written, `${JSON.stringify({ ...settings, assets: { ...assets, binding, run_worker_first: true } }, null, '\t')}\n`);
  await fs.rename(written, settingsFile);
}

/** The Worker that takes the site's place: the holding page's own files from its assets, and 503 for the rest. */
export function workerMaintenanceModule(html: string, files: readonly string[], base: string, binding: string): string {
  return `${MAINTENANCE_NOTE}const PAGE = ${JSON.stringify(html)};
const HEADERS = ${JSON.stringify(MAINTENANCE_HEADERS)};
// The files the holding page loads, and SvelteKit's own hashed files, by the address each is served at.
const FILES = new Set(${JSON.stringify(files.map((f) => `${base}/${f}`))});
const page = (request) => new Response(request.method === 'HEAD' ? null : PAGE, { status: 503, headers: HEADERS });

export default {
	async fetch(request, env) {
		let { pathname } = new URL(request.url);
		try {
			pathname = decodeURIComponent(pathname);
		} catch {
			// Kept as it was sent.
		}
		if ((request.method === 'GET' || request.method === 'HEAD') && FILES.has(pathname)) return env[${JSON.stringify(binding)}].fetch(request);
		// Under a sub-path, the root's robots.txt is not the site's, and stays missing, as it is while the site is public.
		if (${JSON.stringify(Boolean(base))} && pathname === '/robots.txt') return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
		return page(request);
	}
};
`;
}
