/**
 * Password protected on a Node.js server (#2618). Every page of a SvelteKit site is prerendered, and adapter-node's
 * handler sends prerendered pages and the site's files before any server hook runs, so a check in `handle` would guard
 * only the endpoints. As Maintenance does (main/maintenance.ts), the check goes in the one module through which both
 * `node index.js` and `handler.js` reach the build's settings, `adapter-node.js`: it is kept as NODE_SITE_MODULE and
 * replaced by one that
 *
 * - leaves adapter-node's own file tables holding only the lock page's own files (its stylesheets, their fonts, the
 *   logo and the favicon), so nothing else is sent before the check, and no script of the site is;
 * - answers every other request itself: a visitor without a valid session gets the lock page (HTTP 401, `Cache-Control:
 *   no-store`, `X-Robots-Tag: noindex`); the lock page's form posts to UNLOCK_PATH, whose right password sets a signed
 *   session cookie and leads back to the page asked for, and whose wrong one shows the lock page saying so;
 * - for a visitor with a session, sends the site's files from the build's own tables as adapter-node would (redirects
 *   between an address with and without its trailing slash, validators, compressed copies, ranges), and hands
 *   everything else to the site's own server, its hooks and endpoints included. Nothing a visitor with a session is
 *   sent may be kept by a shared cache, or kept by the browser past the session.
 *
 * The password is never in the build: `siteorigin-password.json` beside the server holds its salted PBKDF2-SHA256 hash
 * (shared/site-visibility.ts SitePassword) and the key the session cookies are signed with, made for each export, so a
 * new export ends every session. A missing or unreadable file, or one that is not as written, keeps everyone out.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import { holdingText, LOCK_PAGE_CLASS, PAGE_LOCK_TEXT, PASSWORD_ITERATIONS, type SitePassword } from '@shared/site-visibility';
import { routeDir } from '@shared/routes';
import { HOLDING_RULES, holdingLogo } from '@generator/holding';
import { BASELINE_SECURITY_HEADERS } from '@generator/host-redirects';
import { holdingPageFiles, loadedAddresses, NODE_SITE_MODULE } from './maintenance';

/** The file beside the server that holds the password's hash and the session key. */
export const PASSWORD_CONFIG_FILE = 'siteorigin-password.json';
/** The session cookie's name. */
export const SESSION_COOKIE = 'siteorigin_session';
/** How long a session lasts once the password is given. */
export const SESSION_SECONDS = 7 * 24 * 60 * 60;
/** Where the lock page's form sends the password, under the site's base path. */
export const UNLOCK_PATH = '/_siteorigin/unlock';
/** The headers every lock page answer carries: the site's baseline security headers too, which no hook adds to it (#2956). */
export const LOCK_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex',
  ...Object.fromEntries(BASELINE_SECURITY_HEADERS)
};

const GATE_NOTE = '// Written by SiteOrigin Builder: Password protected is on, so every address asks for the password first.\n';
const ROUTE_GATE_NOTE =
  '// Written by SiteOrigin Builder: some pages are password protected, so their addresses ask for the password first.\n';
/** What the lock page holds where the gate writes the address the visitor asked for, and where it shows a wrong password. */
export const NEXT_MARK = 'name="next" value="__SITEORIGIN_NEXT__"';
export const ERROR_MARK = 'data-so-lock-error hidden';

/** Why Password protected could not be set up in a build: said as the export's stop. */
export class PasswordBuildError extends Error {}

const unexpected = () =>
  new PasswordBuildError(
    'Password protected is on, but the website’s Node.js server is not built as SiteOrigin Builder expects, so the password check could not be added, and nothing was exported. Try again.'
  );

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const ATTRIBUTE = /\s([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const attributesOf = (tag: string): Map<string, string> => {
  const attrs = new Map<string, string>();
  for (const m of tag.replace(/^<[a-z]+/i, '').matchAll(ATTRIBUTE)) attrs.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? '');
  return attrs;
};

const HOST = 'http://site.invalid';
const decodeEntities = (v: string) =>
  v.replace(/&(amp|quot|#39|#x27|lt|gt);/g, (_, e: string) => ({ amp: '&', quot: '"', '#39': "'", '#x27': "'", lt: '<', gt: '>' })[e] ?? _);

/**
 * The link tags of the built not-found page the lock page keeps: the site's stylesheets, its fonts and its icons, each
 * written again with one relation and its address from the root (`base`'s not-found page is served at any address).
 * Scripts, templates and comments are left out first, so nothing written inside them is taken for a tag.
 */
function keptLinks(head: string, base: string): string[] {
  const out: string[] = [];
  const live = head
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|template|noscript|style)(?=[\s>])[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  // Every tag in turn, each read whole with its quoted values, so a link written inside another's value is no tag.
  for (const [tag, name] of live.matchAll(/<([a-z][a-z0-9-]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    if (name.toLowerCase() !== 'link') continue;
    const a = attributesOf(tag);
    const rels = (a.get('rel') ?? '').toLowerCase().split(/\s+/);
    const href = decodeEntities(a.get('href') ?? '').trim();
    if (!href) continue;
    let url: URL;
    try {
      url = new URL(href, `${HOST}${base}/404.html`);
    } catch {
      continue;
    }
    // Another site's stylesheet or font (a font service, say) is loaded from there as it is; nothing else of another site.
    const elsewhere = url.origin !== HOST;
    if (elsewhere && url.protocol !== 'https:') continue;
    const rel = rels.includes('stylesheet')
      ? 'stylesheet'
      : rels.includes('preload') && a.get('as')?.toLowerCase() === 'font'
        ? 'preload'
        : rels.includes('icon')
          ? 'icon'
          : rels.includes('apple-touch-icon')
            ? 'apple-touch-icon'
            : null;
    if (!rel) continue;
    const kept = rel === 'stylesheet' ? ['media'] : rel === 'preload' ? ['as', 'type', 'crossorigin'] : ['type', 'sizes'];
    const attr = (n: string) =>
      a.has(n) ? (a.get(n) === '' && n === 'crossorigin' ? ` ${n}` : ` ${n}="${escapeHtml(decodeEntities(a.get(n)!))}"`) : '';
    out.push(`<link rel="${rel}" href="${escapeHtml(elsewhere ? url.href : url.pathname + url.search)}"${kept.map(attr).join('')}>`);
  }
  return out;
}

const LOCK_RULES = `
	body {
		margin: 0;
	}
	.so-lock__form {
		display: flex !important;
		visibility: visible !important;
		flex-direction: column;
		align-items: stretch;
		gap: var(--so-space-sm, 0.5rem);
		width: min(22rem, 100%);
		margin-block-start: var(--so-space-md, 1rem);
		text-align: start;
	}
	.so-lock__label {
		font-weight: 600;
	}
	.so-lock__label,
	.so-lock__input,
	.so-lock__button {
		display: block !important;
		visibility: visible !important;
		opacity: 1 !important;
	}
	.so-lock__input {
		box-sizing: border-box;
		width: 100%;
		min-height: 2.75rem;
		padding: 0.5rem 0.75rem;
		border: 1px solid var(--so-color-border, currentColor);
		border-radius: var(--so-radius-md, 0.375rem);
		background: var(--so-color-background, #fff);
		color: var(--so-color-text, inherit);
		font: inherit;
	}
	.so-lock__input:focus-visible,
	.so-lock__button:focus-visible {
		outline: 2px solid var(--so-color-focus, currentColor);
		outline-offset: 2px;
	}
	.so-lock__error {
		margin: 0;
		color: var(--so-color-error, #b42318);
	}
	.so-lock__error[hidden] {
		display: none;
	}
	.so-lock__button {
		min-height: 2.75rem;
		padding: 0.5rem 1.25rem;
		border: 0;
		border-radius: var(--so-radius-button, 0.375rem);
		background: var(--so-color-brand, #1f2937);
		color: var(--so-color-on-brand, #fff);
		font-family: var(--so-text-button-family, inherit);
		font-size: var(--so-text-button-size, 1rem);
		font-weight: var(--so-text-button-weight, 600);
		cursor: pointer;
	}
`;

/**
 * The lock page of the site published from `state` under `base`: the holding page's design (shared/site-visibility.ts
 * holdingText in Password protected, the logo the holding page shows) with a password field, in the site's own styles.
 * Those are taken from `notFoundHtml`, the built not-found page, whose addresses are written from the root: its
 * stylesheets, fonts and icons, and nothing else of it, so no script or style of a page can change the form.
 */
export function lockPageHtml(state: ProjectState, base: string, notFoundHtml: string, scope: 'site' | 'page' = 'site'): string {
  // A password protected page of a Public site (#5515) says so in words of its own: the holding page's are the site's.
  const { title, message } = scope === 'page' ? PAGE_LOCK_TEXT : holdingText(state.site, 'password');
  const name = typeof state.site.name === 'string' ? state.site.name.trim() : '';
  const html = attributesOf(notFoundHtml.match(/<html(?=[\s>])[^>]*>/i)?.[0] ?? '<html>');
  const lang = html.get('lang') || (typeof state.site.language === 'string' ? state.site.language : 'en');
  const dir = html.get('dir') === 'rtl' ? 'rtl' : 'ltr';
  const head = notFoundHtml.match(/<head(?=[\s>])[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  const logo = holdingLogo(state);
  const img = logo
    ? `\n\t\t\t<img class="so-holding__logo" src="${escapeHtml(
        `${base}/${logo.file
          .replace(/^static\//, '')
          .split('/')
          .map(encodeURIComponent)
          .join('/')}`
      )}" alt="${escapeHtml(logo.alt)}"${logo.width ? ` width="${logo.width}"` : ''}${logo.height ? ` height="${logo.height}"` : ''}>`
    : '';
  const paragraphs = message
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map(
      (p) =>
        `\n\t\t\t<p class="so-holding__message">${p
          .split('\n')
          .map((line) => escapeHtml(line.trim()))
          .join('<br>')}</p>`
    )
    .join('');
  return `<!doctype html>
<html lang="${escapeHtml(lang)}" dir="${dir}">
	<head>
		<meta charset="utf-8">
		<meta name="viewport" content="width=device-width, initial-scale=1">
		<title>${escapeHtml(name && name !== title ? `${title} · ${name}` : title)}</title>
		<meta name="robots" content="noindex">
		${keptLinks(head, base).join('\n\t\t')}
		<style>${HOLDING_RULES}${LOCK_RULES}</style>
	</head>
	<body>
		<main class="so-holding ${LOCK_PAGE_CLASS}">
		<div class="so-container so-holding__inner">${img}
			<h1 class="so-holding__title">${escapeHtml(title)}</h1>${paragraphs}
			<form class="so-lock__form" method="post" action="${escapeHtml(`${base}${UNLOCK_PATH}`)}">
				<input type="hidden" ${NEXT_MARK}>
				<label class="so-lock__label" for="so-lock-password">Password</label>
				<input class="so-lock__input" id="so-lock-password" name="password" type="password" autocomplete="current-password" required autofocus>
				<p class="so-lock__error" role="alert" ${ERROR_MARK}>That password isn’t right. Try again.</p>
				<button class="so-lock__button" type="submit">Continue</button>
			</form>
		</div>
		</main>
	</body>
</html>
`;
}

/** The lock page as the gate sends it: leading back to `next`, saying whether a password was wrong. */
export function lockPageFor(html: string, next: string, wrong: boolean): string {
  const page = html.replace(NEXT_MARK, () => `name="next" value="${escapeHtml(next)}"`);
  return wrong ? page.replace(ERROR_MARK, 'data-so-lock-error') : page;
}

const b64url = (bytes: Buffer) => bytes.toString('base64url');

/** The settings file a protected server reads its password from: the hash, and a session key made for this export. */
export function passwordConfig(password: SitePassword, key: Buffer = randomBytes(32)): string {
  return `${JSON.stringify({ version: 1, algorithm: 'PBKDF2-SHA256', iterations: password.iterations, salt: password.salt, hash: password.hash, key: b64url(key) }, null, '\t')}\n`;
}

/**
 * A session cookie's value for the server whose settings hold `key` (base64url) under `base`, valid until `expires`
 * (seconds since 1970): what a visitor gets for the right password, and what the export's own checks open pages with.
 */
export function sessionValue(key: string, base: string, expires: number): string {
  const payload = `v1.${expires}`;
  const mac = createHmac('sha256', Buffer.from(key, 'base64url'))
    .update(`${payload}|${base || '/'}`)
    .digest('base64url');
  return `${payload}.${mac}`;
}

/** The session key in a settings file written by passwordConfig, or null when it is not one. */
export function configKey(text: string): string | null {
  try {
    const key = (JSON.parse(text) as { key?: unknown }).key;
    return typeof key === 'string' && Buffer.from(key, 'base64url').length === 32 ? key : null;
  } catch {
    return null;
  }
}

/**
 * Put the password check in front of the Node.js server built in `out` (adapter-node's folder) for the site published
 * from `state` under `base`, checking `password`. Throws PasswordBuildError when the build is not adapter-node's as
 * expected. Returns the session key, for the export's own checks to open its pages with.
 */
export async function protectNodeServer(
  out: string,
  base: string,
  state: ProjectState,
  password: SitePassword,
  routes: readonly string[] | null = null
): Promise<{ key: string }> {
  const own = join(out, 'adapter-node.js');
  const text = await fs.readFile(own, 'utf8').catch(() => null);
  const named = [
    'export { server }',
    'export const dir',
    'export const base',
    'export const app_path',
    'export const mime_types',
    'export const assets',
    'export const prerendered_assets'
  ];
  if (text === null || !named.every((n) => text.includes(n)) || text.startsWith(GATE_NOTE) || text.startsWith(ROUTE_GATE_NOTE))
    throw unexpected();
  if (await fs.lstat(join(out, NODE_SITE_MODULE)).catch(() => null)) throw unexpected();
  const mount = base.split('/').filter(Boolean);
  const notFound = await fs.readFile(join(out, 'prerendered', ...mount, '404.html'), 'utf8').catch(() => null);
  if (notFound === null) throw unexpected();
  const lock = lockPageHtml(state, base, notFound, routes ? 'page' : 'site');
  // Only some pages protected (#5515): the rest of the site is served as adapter-node serves it, and the gate guards
  // those pages' addresses and the scripts their words are built into. Otherwise only the lock page's own files are open.
  const guard: RouteGuard | null = routes ? { base, routes: [...routes], files: await guardedClientFiles(out, mount, routes) } : null;
  const files = guard
    ? []
    : await lockPageFiles([join(out, 'client', ...mount), join(out, 'prerendered', ...mount)], base, lock, unexpected);
  const key = randomBytes(32);
  const config = join(out, PASSWORD_CONFIG_FILE);
  await fs.writeFile(config, passwordConfig(password, key), { mode: 0o600 });
  await fs.rename(own, join(out, NODE_SITE_MODULE));
  await fs.writeFile(own, nodePasswordModule(lock, files, guard));
  return { key: b64url(key) };
}

/** What the gate guards while only some pages are protected (#5515): their routes, and their pages' own client files. */
export interface RouteGuard {
  /** The base path the site was built under ("/shop", or ""): what folderGuardedRoutes puts before each route. */
  base: string;
  /** The protected routes ("/wholesale/"), each guarded at every address it is served at. */
  routes: string[];
  /** Files under the base path ("_app/immutable/nodes/3.abc.js") that hold a protected page's words. */
  files: string[];
}

/**
 * The client files of the Node.js server built in `out` that hold the words of a page at one of `routes`: each route's
 * own page module, which SvelteKit builds the page's markup into. Its server build names it for each page
 * (server/nodes/N.js: the page component it loads, and `imports`, whose first file is the page's own client module).
 * A protected route whose page module isn't found there stops the build, so a page's words are never left open.
 */
export async function guardedClientFiles(out: string, mount: readonly string[], routes: readonly string[]): Promise<string[]> {
  return pageClientFiles(join(out, 'server', 'nodes'), join(out, 'client', ...mount), routes, unexpected);
}

/**
 * The files below `client` (the served client files at the base path) that hold the words of a page at one of
 * `routes`, read from the server build's nodes in `nodes` (see guardedClientFiles): a Node.js server's own, or a static
 * website's (#5516), whose build keeps them in the project's `.svelte-kit/output/server/nodes`. Throws `fail()` when a
 * protected route's page module isn't found.
 */
export async function pageClientFiles(
  nodes: string,
  client: string,
  routes: readonly string[],
  fail: () => Error
): Promise<string[]> {
  const names = await fs.readdir(nodes).catch(() => null);
  if (!names) throw fail();
  const byPage = new Map<string, string>();
  for (const name of names) {
    if (!/^\d+\.js$/.test(name)) continue;
    const text = await fs.readFile(join(nodes, name), 'utf8').catch(() => '');
    const page = /['"]\.\.\/entries\/pages\/((?:[^'"]*\/)?)_page\.svelte\.js['"]/.exec(text);
    const imports = /export\s+const\s+imports\s*=\s*(\[[^\]]*\])/.exec(text);
    if (!page || !imports) continue;
    let list: unknown;
    try {
      list = JSON.parse(imports[1]);
    } catch {
      continue;
    }
    const first = Array.isArray(list) ? list[0] : undefined;
    if (typeof first === 'string') byPage.set(page[1].replace(/\/$/, ''), first);
  }
  const files = new Set<string>();
  for (const route of routes) {
    const file = byPage.get(routeDir(route));
    // Within the client folder, and there: anything else is a build the gate can't vouch for.
    if (!file || !/^[\w.-]+(?:\/[\w.-]+)*\.m?js$/.test(file) || file.split('/').includes('..')) throw fail();
    if (!(await fs.stat(join(client, ...file.split('/'))).catch(() => null))?.isFile()) throw fail();
    files.add(file);
  }
  const owned = [...lazilyOwned(await clientScripts(client), files)];
  // A script's source map, when the build writes them, holds the same words.
  const maps: string[] = [];
  for (const file of owned)
    if ((await fs.stat(join(client, ...`${file}.map`.split('/'))).catch(() => null))?.isFile()) maps.push(`${file}.map`);
  return [...owned, ...maps];
}

/** Every script below `root` (a site's client files), by its path from there with forward slashes, with its text. */
async function clientScripts(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    for (const e of await fs.readdir(rel ? join(root, rel) : root, { withFileTypes: true }).catch(() => [])) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path, depth + 1);
      else if (e.isFile() && /\.m?js$/i.test(e.name)) out.set(path, await fs.readFile(join(root, path), 'utf8').catch(() => ''));
    }
  };
  await walk('', 0);
  return out;
}

/**
 * `guarded` (paths of `scripts`), with every script only they load: one a protected page imports when it needs it (a
 * protected collection's index loads its entries for visitors' searches and filters, #1894), or a chunk only protected
 * pages share, holds their words too. One that any other script loads, at any remove, stays open, as the pages that
 * need it do: open are the scripts nothing loads (the app's entry points, and any loaded in a way not read here) apart
 * from `guarded`, and every script those load. Chunks protected pages reach and nothing open does, even ones loading
 * each other, are guarded.
 */
export function lazilyOwned(scripts: ReadonlyMap<string, string>, guarded: Iterable<string>): Set<string> {
  const loads = new Map<string, Set<string>>();
  const loaded = new Set<string>();
  for (const [path, text] of scripts) {
    const dir = path.split('/').slice(0, -1);
    const targets = new Set<string>();
    // `import("./x.js")` when needed, and `import "./x.js"` or `from "./x.js"` at once: a chunk only protected pages share.
    for (const m of text.matchAll(/(?:\bimport\s*\(\s*|\bimport\s*|\bfrom\s*)(["'`])(\.{1,2}\/[^"'`]+?)\1/g)) {
      const parts = [...dir];
      for (const seg of m[2].split('/')) {
        if (seg === '..') parts.pop();
        else if (seg !== '.') parts.push(seg);
      }
      const target = parts.join('/');
      if (scripts.has(target) && target !== path) (targets.add(target), loaded.add(target));
    }
    loads.set(path, targets);
  }
  const seed = new Set(guarded);
  const open = new Set<string>();
  const queue = [...scripts.keys()].filter((path) => !seed.has(path) && !loaded.has(path));
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    if (open.has(path) || seed.has(path)) continue;
    open.add(path);
    for (const target of loads.get(path) ?? []) queue.push(target);
  }
  // Only what the guarded scripts reach is theirs to guard: a script loaded some way not read here (a worker started by
  // its address) is left as it is, whatever loads it.
  const reached = new Set<string>();
  const next = [...seed];
  for (let path = next.pop(); path !== undefined; path = next.pop()) {
    if (reached.has(path)) continue;
    reached.add(path);
    for (const target of loads.get(path) ?? []) next.push(target);
  }
  return new Set([...seed, ...[...reached].filter((path) => !open.has(path))]);
}

/**
 * The lock page's own files, looked for in `roots` (the served folders at the base path): what it names itself (its
 * stylesheets, fonts, icons and logo, and favicon.ico), and the stylesheets and fonts those stylesheets load. Nothing
 * else a stylesheet names (a section's background picture, say) is let out, and robots.txt stays behind the check.
 */
export async function lockPageFiles(roots: readonly string[], base: string, lock: string, fail: () => Error): Promise<string[]> {
  const direct = new Set(await holdingPageFiles(roots, base, lock.replace(/<link rel="stylesheet"[^>]*>/g, '')));
  const files = (await holdingPageFiles(roots, base, lock)).filter(
    (f) => f !== 'robots.txt' && (direct.has(f) || /\.(css|woff2?|ttf|otf|eot)$/i.test(f))
  );
  // A lock page that loads a script would be a way past it: it has none, and no script of the site is let through.
  if (files.some((f) => /\.m?js$/i.test(f)) || loadedAddresses(lock).some((a) => /\.m?js(?:[?#]|$)/i.test(a))) throw fail();
  return files;
}

/** The module that takes adapter-node.js's place on a Password protected site (see the top of this file). */
export function nodePasswordModule(lock: string, files: readonly string[], guard: RouteGuard | null = null): string {
  return `${guard ? ROUTE_GATE_NOTE : GATE_NOTE}import { createHmac, pbkdf2, timingSafeEqual } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import * as site from './${NODE_SITE_MODULE}';

export * from './${NODE_SITE_MODULE}';

const LOCK = ${JSON.stringify(lock)};
const LOCK_HEADERS = ${JSON.stringify(LOCK_HEADERS)};
const NEXT_MARK = ${JSON.stringify(NEXT_MARK)};
const ERROR_MARK = ${JSON.stringify(ERROR_MARK)};
const COOKIE = ${JSON.stringify(SESSION_COOKIE)};
const SESSION_SECONDS = ${SESSION_SECONDS};
const UNLOCK = \`\${site.base}${UNLOCK_PATH}\`;
// The lock page's own files, by the address each is served at: the only ones sent before the check.
const OPEN = new Set(${JSON.stringify(files)}.map((file) => \`\${site.base}/\${file}\`));
// Nothing a visitor with a session is sent is kept by a shared cache, or used by the browser without asking again.
const PRIVATE = 'private, no-cache';
const PRIVATE_PAGE = 'private, no-store';
// The longest form the unlock address reads, and how many passwords are checked at once.
const FORM_MAX = 8192;
const CHECKS_MAX = 4;
const WAITING_MAX = 32;

// The password's hash and the session key (${PASSWORD_CONFIG_FILE}): with none that can be read, no one gets in.
const config = (() => {
	try {
		const raw = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), ${JSON.stringify(PASSWORD_CONFIG_FILE)}), 'utf8'));
		// Exactly as written: base64url of the right length, which decodes back to itself, and nothing else.
		const bytes = (value, length) => {
			if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('not as written');
			const decoded = Buffer.from(value, 'base64url');
			if (decoded.length !== length || decoded.toString('base64url') !== value) throw new Error('not as written');
			return decoded;
		};
		if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).sort().join() !== 'algorithm,hash,iterations,key,salt,version') throw new Error('not as written');
		if (raw.version !== 1 || raw.algorithm !== 'PBKDF2-SHA256' || !Number.isInteger(raw.iterations) || raw.iterations < 10000 || raw.iterations > ${PASSWORD_ITERATIONS}) throw new Error('not as written');
		return { iterations: raw.iterations, salt: bytes(raw.salt, 16), hash: bytes(raw.hash, 32), key: bytes(raw.key, 32) };
	} catch (e) {
		console.error(\`The site's password settings (${PASSWORD_CONFIG_FILE}) could not be read, so every visitor asking for a protected address sees the lock page: \${e instanceof Error ? e.message : e}\`);
		return null;
	}
})();

// Only some pages protected: their routes, and the client files that hold their words (null while the whole site is).
const GUARD = ${guard ? JSON.stringify(guard) : 'null'};
const GUARDED_ROUTES = new Set((GUARD?.routes ?? []).map((route) => \`\${site.base}\${route.replace(/\\/+$/, '')}\`));
const GUARDED_FILES = new Set((GUARD?.files ?? []).map((file) => \`\${site.base}/\${file}\`));
// Whether an address (decoded, as the build's tables key it) is one a protected page is served at: its route with or
// without its trailing slash, its page file, its data for client-side navigation, or a file that holds its words.
const guarded = (address) => {
	if (GUARDED_FILES.has(address)) return true;
	const route = address.replace(/\\/(?:__data\\.json|index\\.html(?:\\.md)?)$/, '').replace(/\\.html$/, '').replace(/\\/+$/, '');
	return GUARDED_ROUTES.has(route);
};
const keep = (address) => (GUARD ? !guarded(address) : OPEN.has(address));
const only = (table) => ({ ...table, entries: (table?.entries ?? []).filter(([address]) => keep(address)), aliases: (table?.aliases ?? []).filter(([alias, address]) => keep(alias) && keep(address)) });

export const assets = only(site.assets);
export const prerendered_assets = only(site.prerendered_assets);

// The site's files, as adapter-node's own handler finds them (its create_file_map), for visitors with a session.
const resolve = (root, table) => {
	const files = new Map();
	for (const [key, entry] of table?.entries ?? []) {
		let type = site.mime_types[entry.file.slice(entry.file.lastIndexOf('.'))];
		if (type === 'text/html') type += ';charset=utf-8';
		files.set(key, { ...entry, file: join(root, entry.file), type });
	}
	for (const [alias, key] of table?.aliases ?? []) if (files.has(key)) files.set(alias, files.get(key));
	return files;
};
const slashLocation = (pathname) => {
	const segment = pathname.replace(/\\/$/, '').split('/').at(-1).split('%').map(encodeURI).join('%');
	return pathname.endsWith('/') ? \`../\${segment}\` : \`./\${segment}/\`;
};
const FILES = resolve(\`\${site.dir}/client\${site.base}\`, site.assets);
const prerendered = resolve(\`\${site.dir}/prerendered\${site.base}\`, site.prerendered_assets);
for (const [key, asset] of prerendered) if (!FILES.has(key)) FILES.set(key, asset);
for (const key of prerendered.keys()) {
	const inverted = key.at(-1) === '/' ? key.slice(0, -1) : key + '/';
	if (inverted && !FILES.has(inverted)) FILES.set(inverted, { location: slashLocation(inverted) });
}

const sign = (payload) => createHmac('sha256', config.key).update(\`\${payload}|\${site.base || '/'}\`).digest();
// Every session cookie sent: a browser sends one for each path it was set for (another site under the root, say).
const sessions = (request) => {
	const out = [];
	for (const part of (request.headers.get('cookie') ?? '').split(';')) {
		const at = part.indexOf('=');
		if (at > 0 && part.slice(0, at).trim() === COOKIE) out.push(part.slice(at + 1).trim());
	}
	return out.slice(0, 8);
};
const validSession = (value) => {
	const m = /^v1\\.(\\d{1,12})\\.([A-Za-z0-9_-]{43})$/.exec(value);
	if (!m || Number(m[1]) * 1000 <= Date.now()) return false;
	const given = Buffer.from(m[2], 'base64url');
	const wanted = sign(\`v1.\${m[1]}\`);
	return given.length === wanted.length && timingSafeEqual(given, wanted);
};
const hasSession = (request) => !!config && sessions(request).some(validSession);
const sessionCookie = (request) => {
	const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
	const payload = \`v1.\${expires}\`;
	const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
	return \`\${COOKIE}=\${payload}.\${sign(payload).toString('base64url')}; Path=\${site.base || '/'}; Max-Age=\${SESSION_SECONDS}; HttpOnly; SameSite=Lax\${secure}\`;
};

// A few passwords are checked at once; the rest wait their turn, and past WAITING_MAX are asked to try again.
let checking = 0;
const waiting = [];
const turn = () => {
	if (checking < CHECKS_MAX) {
		checking++;
		return Promise.resolve(true);
	}
	if (waiting.length >= WAITING_MAX) return Promise.resolve(false);
	return new Promise((go) => waiting.push(go));
};
const done = () => {
	const next = waiting.shift();
	if (next) next(true);
	else checking--;
};
const rightPassword = async (password) => {
	if (!config) return false;
	if (!(await turn())) return null;
	try {
		const derived = await new Promise((done, fail) => pbkdf2(password, config.salt, config.iterations, 32, 'sha256', (e, key) => (e ? fail(e) : done(key))));
		return timingSafeEqual(derived, config.hash);
	} catch {
		return false;
	} finally {
		done();
	}
};

// Where the visitor was going: an address of this site, under its base path, or its home page.
const within = (next) => {
	if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || /[\\\\\\u0000-\\u001f]/.test(next)) return \`\${site.base}/\`;
	try {
		const url = new URL(next, 'http://site.invalid');
		if (url.origin !== 'http://site.invalid') return \`\${site.base}/\`;
		if (site.base && url.pathname !== site.base && !url.pathname.startsWith(\`\${site.base}/\`)) return \`\${site.base}/\`;
		if (url.pathname === UNLOCK || url.pathname.startsWith('//')) return \`\${site.base}/\`;
		const to = url.pathname + url.search;
		// Short enough to come back in the form, which is read only so far.
		if (to.length <= 2048) return to;
		return url.pathname.length <= 2048 ? url.pathname : \`\${site.base}/\`;
	} catch {
		return \`\${site.base}/\`;
	}
};
const lockPage = (request, next, wrong, status = 401) => {
	const page = LOCK.replace(NEXT_MARK, () => \`name="next" value="\${next.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"\`);
	return new Response(request.method === 'HEAD' ? null : wrong ? page.replace(ERROR_MARK, () => 'data-so-lock-error') : page, { status, headers: status === 503 ? { ...LOCK_HEADERS, 'retry-after': '5' } : LOCK_HEADERS });
};
// At most FORM_MAX bytes of a form, or null when it is longer or not one.
// A longer one is read to its end (adapter-node's BODY_SIZE_LIMIT bounds it) and set aside, so the answer reaches the visitor.
const readForm = async (request) => {
	if ((request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded' || !request.body) return null;
	const reader = request.body.getReader();
	const chunks = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size <= FORM_MAX) chunks.push(value);
		}
	} catch {
		return null;
	}
	return size > FORM_MAX ? null : new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
};
const unlock = async (request) => {
	if (request.method !== 'POST') return lockPage(request, \`\${site.base}/\`, false, request.method === 'GET' || request.method === 'HEAD' ? 401 : 405);
	const form = await readForm(request);
	const next = within(form?.get('next'));
	const password = form?.get('password');
	const right = typeof password === 'string' && password && password.length <= 1024 ? await rightPassword(password) : false;
	// Too many at once: asked to try again, never told the password was wrong.
	if (right === null) return lockPage(request, next, false, 503);
	if (!right) return lockPage(request, next, true);
	return new Response(null, { status: 303, headers: { location: next, 'set-cookie': sessionCookie(request), 'cache-control': 'no-store' } });
};

const accepts = (request, asset) => {
	if (!asset.br && !asset.gz) return null;
	const weights = new Map();
	for (const part of (request.headers.get('accept-encoding') ?? '').toLowerCase().split(',')) {
		const [coding, ...params] = part.split(';');
		let weight = 1;
		for (const param of params) {
			const [name, value] = param.split('=');
			if (name.trim() === 'q') weight = parseFloat(value) || 0;
		}
		weights.set(coding.trim(), weight);
	}
	const weight = (coding) => weights.get(coding) ?? weights.get('*') ?? 0;
	const br = asset.br ? weight('br') : 0;
	const gz = asset.gz ? weight('gzip') : 0;
	return gz > br ? 'gz' : br > 0 ? 'br' : null;
};
const matches = (header, etag) => !!header && (header.trim() === '*' || header.split(',').some((tag) => tag.trim().replace(/^W\\//, '') === etag));

// One of the site's files, as adapter-node's own handler sends it (its serve_static), kept private.
const sendFile = (request, asset, search) => {
	if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD', 'cache-control': PRIVATE_PAGE } });
	if ('location' in asset) return new Response(null, { status: 308, headers: { location: asset.location + search, 'cache-control': PRIVATE_PAGE } });
	let file = asset.file;
	let size = asset.size;
	let etag = \`"\${asset.etag}"\`;
	const variant = accepts(request, asset);
	if (variant) {
		size = asset[variant];
		file += \`.\${variant}\`;
		etag = \`"\${asset.etag}.\${variant}"\`;
	}
	// A page is never kept; another file is kept only to be asked for again, past the password, before each use.
	const headers = { etag, 'cache-control': /\\.html?$/i.test(asset.file) ? PRIVATE_PAGE : PRIVATE };
	if (asset.br || asset.gz) headers.vary = 'Accept-Encoding';
	if (matches(request.headers.get('if-none-match'), etag)) return new Response(null, { status: 304, headers });
	headers['content-length'] = String(size);
	headers['accept-ranges'] = 'bytes';
	if (asset.type) headers['content-type'] = asset.type;
	if (variant) headers['content-encoding'] = variant === 'gz' ? 'gzip' : 'br';
	const range = {};
	let status = 200;
	const ifRange = request.headers.get('if-range');
	const asked = request.headers.get('range');
	if (request.method === 'GET' && asked && (!ifRange || ifRange === etag)) {
		const m = /^bytes=(\\d*)-(\\d*)$/.exec(asked);
		if (m && (m[1] || m[2])) {
			let start = m[1] ? parseInt(m[1], 10) : NaN;
			let end = m[2] ? parseInt(m[2], 10) : size - 1;
			if (isNaN(start)) {
				start = Math.max(size - end, 0);
				end = size - 1;
			} else end = Math.min(end, size - 1);
			if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': \`bytes */\${size}\`, 'cache-control': PRIVATE_PAGE } });
			status = 206;
			headers['content-range'] = \`bytes \${start}-\${end}/\${size}\`;
			headers['content-length'] = String(end - start + 1);
			range.start = start;
			range.end = end;
		}
	}
	return new Response(request.method === 'HEAD' ? null : Readable.toWeb(createReadStream(file, range)), { status, headers });
};

// What the site's own server answered, kept private: it may say it can be cached, but not past the password.
const privately = (response) => {
	const headers = new Headers(response.headers);
	headers.set('cache-control', PRIVATE_PAGE);
	// Nor may a CDN keep it by a header of its own.
	for (const name of ['cdn-cache-control', 'cloudflare-cdn-cache-control', 'vercel-cdn-cache-control', 'netlify-cdn-cache-control', 'surrogate-control', 'edge-control', 'x-accel-expires', 'expires']) headers.delete(name);
	return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

export const server = {
	async init(options) {
		return site.server.init(options);
	},
	async respond(request, options) {
		const url = new URL(request.url);
		let pathname = url.pathname;
		if (pathname.includes('%')) {
			try {
				pathname = pathname.split('%25').map(decodeURI).join('%25');
			} catch {
				// Kept as it was sent: it names no file.
			}
		}
		// The password is taken only at its own address, before any session is looked at, so it never reaches the site.
		if (url.pathname === UNLOCK) return unlock(request);
		// Only some pages protected: every other address is answered as the site answers it, with no session needed.
		if (GUARD && !guarded(pathname)) return site.server.respond(request, options);
		if (!hasSession(request)) return lockPage(request, within(url.pathname + url.search), false);
		const asset = FILES.get(pathname);
		const answer = asset ? sendFile(request, asset, url.search) : privately(await site.server.respond(request, options));
		// A protected page is never listed, even by a visitor with the password.
		if (GUARD) answer.headers.set('x-robots-tag', 'noindex');
		return answer;
	}
};
`;
}

/**
 * What is wrong with an answer that should be the lock page (null when it is): HTTP 401, not to be stored or listed,
 * and the lock page. `body` is read only when the rest holds; null skips it (a HEAD request's answer).
 */
export async function lockAnswerProblem(
  res: { status: number; headers: { get(name: string): string | null } },
  body: (() => Promise<string>) | null
): Promise<string | null> {
  if (res.status !== 401) return `HTTP ${res.status}`;
  if (!/(^|,)\s*no-store\s*(,|$)/i.test(res.headers.get('cache-control') ?? '')) return 'HTTP 401 that may be stored';
  if (!/(^|,)\s*noindex\s*(,|$)/i.test(res.headers.get('x-robots-tag') ?? '')) return 'HTTP 401 without X-Robots-Tag: noindex';
  if ((res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'text/html') return 'HTTP 401 without a page';
  if (body && !isLockHtml(await body().catch(() => ''))) return 'HTTP 401 without the lock page';
  return null;
}

/** Whether the lock page is in `html`: an element with its class, and a password field. */
export const isLockHtml = (html: string | null | undefined): boolean =>
  !!html &&
  new RegExp(`<[a-z][^>]*\\sclass=(["'])(?:[^"']*\\s)?${LOCK_PAGE_CLASS}(?:\\s[^"']*)?\\1`, 'i').test(html) &&
  /<input[^>]*\stype=(["']?)password\1/i.test(html);

/** How long the export waits for its own server's answer to each request. */
const PROBE_MS = 10_000;

/**
 * The first of the website's addresses, served at `siteRoot` (its origin and base path), that a visitor without the
 * password is not answered at with the lock page, with what it answered instead; null when all are. `paths`, under
 * the base path: its home page, an address it does not have, and any of its files to check; with `wholeSite` false
 * (only some pages protected, #5515), `paths` alone.
 */
export async function unlockedAddress(
  siteRoot: string,
  paths: readonly string[],
  signal?: AbortSignal,
  get: typeof fetch = fetch,
  wrongPassword = false,
  wholeSite = true
): Promise<{ path: string; answer: string } | null> {
  // While only some pages are protected (#5515), only `paths` (theirs) are locked: the home page and a missing address are open.
  const asks: Array<{ path: string; init?: RequestInit }> = [
    ...(wholeSite ? ['/', `/siteorigin-check-${randomBytes(6).toString('hex')}/`] : []),
    ...paths
  ].map((path) => ({ path }));
  // With `wrongPassword`, a wrong password given at the unlock address too, which says so.
  if (wrongPassword)
    asks.push({
      path: UNLOCK_PATH,
      init: {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ next: '/', password: randomBytes(12).toString('hex') }).toString()
      }
    });
  for (const { path, init } of asks) {
    const url = siteRoot + path;
    let problem: string | null;
    try {
      const res = await get(url, {
        redirect: 'manual',
        ...init,
        headers: { 'cache-control': 'no-cache', ...(init?.headers as Record<string, string> | undefined) },
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)]) : AbortSignal.timeout(PROBE_MS)
      });
      try {
        let page = '';
        problem = await lockAnswerProblem(res, async () => (page = await res.text()));
        if (!problem && init && !/data-so-lock-error(?!\s+hidden)/.test(page))
          problem = 'the lock page without saying the password was wrong';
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

/**
 * What the Node.js server in the folder `dir` already asks the password for, from the gate written into it: `'all'`
 * for a Password protected site's, the paths of the protected pages for one that protects some (#5515), each route
 * under the base path it was built with ("/shop/wholesale/"), and null for a folder whose server asks for none (or
 * that holds no server, or one that can't be read).
 */
export async function folderGuardedRoutes(dir: string): Promise<'all' | string[] | null> {
  const text = await fs.readFile(join(dir, 'adapter-node.js'), 'utf8').catch(() => null);
  if (text === null) return null;
  if (text.startsWith(GATE_NOTE)) return 'all';
  if (!text.startsWith(ROUTE_GATE_NOTE)) return null;
  const line = /^const GUARD = (.*);$/m.exec(text)?.[1];
  try {
    const guard = line ? (JSON.parse(line) as Partial<RouteGuard> | null) : null;
    if (!Array.isArray(guard?.routes) || typeof guard.base !== 'string') return null;
    const base = guard.base;
    return guard.routes.filter((r): r is string => typeof r === 'string').map((r) => `${base}${r}`);
  } catch {
    return null;
  }
}

/** The first script file below `root` (a site's client files), relative to it with forward slashes: one the check keeps behind the password. */
export async function firstScriptFile(root: string): Promise<string | null> {
  const walk = async (rel: string, depth: number): Promise<string | null> => {
    const entries = await fs.readdir(rel ? join(root, rel) : root, { withFileTypes: true }).catch(() => []);
    for (const e of entries) if (e.isFile() && /\.js$/i.test(e.name)) return rel ? `${rel}/${e.name}` : e.name;
    if (depth >= 6) return null;
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const found = await walk(rel ? `${rel}/${e.name}` : e.name, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk('', 0);
}
