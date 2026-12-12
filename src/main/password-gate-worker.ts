/**
 * Password protected on Cloudflare (#2619): the password check of a Node.js server (password-gate.ts, #2618) written
 * for Cloudflare's Workers runtime, in front of everything the site sends there.
 *
 * - A static website: a `_worker.js` at the root of its files (Pages' advanced mode). Pages runs it for every request
 *   when the deployment has no `_routes.json`, and never serves it as a file; it hands what a visitor with a session
 *   asks for to the files (`env.ASSETS`), whose `_redirects` and `_headers` still apply. Publish › Cloudflare Pages
 *   sends it as a part of its own (hosting/cloudflare.ts), as `wrangler pages deploy` does. While the site is Public
 *   with password protected pages (#5515, #5516), its route variant asks for the password only at those pages'
 *   addresses and the scripts that hold their words, and hands every other request to the files as it was asked.
 * - A full site on a Worker (adapter-cloudflare): its entry is kept as WORKER_SITE_MODULE and replaced by the check,
 *   which hands a visitor with a session to it, and its wrangler.json runs the Worker before its static assets
 *   (`run_worker_first`), which would otherwise be sent as they are. As with Maintenance (maintenance.ts), the check
 *   runs before the site's own Worker, so nothing it keeps in Cloudflare's cache is read for a visitor without one.
 *
 * Both answer as the Node.js server does: the same lock page (401, `no-store`, `noindex`), the same unlock address and
 * form, the same signed session cookie (password-gate.ts sessionValue mints one), and private caching for everything
 * a visitor with a session is sent. The password's salted hash and a session key made for this build are written into
 * the module, which Cloudflare runs and never serves. Anything that goes wrong in the check keeps the visitor out.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { ProjectState } from '@shared/types';
import { PASSWORD_ITERATIONS, type SitePassword } from '@shared/site-visibility';
import {
  ERROR_MARK,
  LOCK_HEADERS,
  lockPageFiles,
  lockPageHtml,
  NEXT_MARK,
  pageClientFiles,
  PasswordBuildError,
  SESSION_COOKIE,
  SESSION_SECONDS,
  UNLOCK_PATH
} from './password-gate';
import { pagesFormRouteJs } from '@generator/builtin-forms';

/** The file at the root of a static website that Cloudflare Pages runs in front of it. */
export const PAGES_GATE_FILE = '_worker.js';
/** What a full site's own Worker entry is kept as, beside the check that takes its place. */
export const WORKER_SITE_MODULE = 'siteorigin-site.js';
/** The first line of every check this module writes: how a host's publish knows the gate from a file of the site's own. */
export const WORKER_GATE_NOTE =
  '// Written by SiteOrigin Builder: Password protected is on, so every address asks for the password first.\n';
/** The files at the root of a static website that would take the gate's place, or route requests around it. */
export const PAGES_SERVER_FILES = ['_worker.js', '_worker.bundle', '_routes.json'] as const;

/**
 * The first line of the check a Public static website on Cloudflare Pages runs while only some of its pages are
 * password protected (#5515, #5516): it asks for the password at their addresses alone.
 */
export const PAGES_ROUTE_GATE_NOTE =
  '// Written by SiteOrigin Builder: some pages are password protected, so their addresses ask for the password first.\n';

/** Whether `text` is a check this module wrote for a whole site. */
export const isWorkerGate = (text: string): boolean => text.startsWith(WORKER_GATE_NOTE);
/** Whether `text` is a check this module wrote for some pages of a static website on Cloudflare Pages (#5516). */
export const isPagesRouteGate = (text: string): boolean => text.startsWith(PAGES_ROUTE_GATE_NOTE);

/**
 * The first rule of a `_redirects` (`text`) that answers one address with another's content (status 200, Cloudflare's
 * rewrite or proxy, however its status is spelled: Cloudflare reads it as a number), or undefined. Such a rule would
 * let a file the lock page loads before the password stand in for any other: Builder writes none, and a website's own
 * is refused while it is protected.
 */
export function rewriteRule(text: string): string | undefined {
  return text.split(/\r?\n/).find((line) => {
    const parts = line.trim().split(/\s+/);
    return !parts[0]?.startsWith('#') && parts.length >= 3 && Number(parts[2].replace(/!$/, '')) === 200;
  });
}
const rewriteStop = (rule: string, host: string) =>
  new PasswordBuildError(
    `Password protected is on, but the website’s _redirects has a rule that shows one address’s content at another (${rule.trim()}), which could show a page or file without the password on ${host}, so nothing was delivered. Remove the rule from static/_redirects, then try again.`
  );

export interface WorkerGateOptions {
  /** The lock page, as lockPageHtml makes it. */
  lock: string;
  /** The lock page's own files, relative to the base path: the only ones sent before the check. */
  files: readonly string[];
  /** The site's base path ("" or "/sub"). */
  base: string;
  password: SitePassword;
  /** The session key (32 bytes, base64url). */
  key: string;
  /** The static files' binding: `ASSETS` on Pages, the Worker's own (its wrangler.json) on a full site. */
  binding: string;
  /** The site's own Worker module, imported to answer a visitor with a session; null on Pages (the files answer). */
  site: string | null;
  /**
   * On Pages, the site's built-in form handler (generator/builtin-forms.ts pagesFormRouteJs, #5509): it answers its own
   * address for a visitor with a session, and a visitor without one is refused before anything they send is read.
   */
  forms?: string;
  /**
   * On Pages, only some pages protected (#5516): their routes ("/wholesale/") and the files under the base path that
   * hold their words ("_app/immutable/nodes/3.abc.js"). Only those ask for the password; every other address goes to
   * the files as it was asked, without the session being looked at.
   */
  guard?: PagesRouteGuard;
}

/** What a Pages check guards while only some pages are protected (#5516). */
export interface PagesRouteGuard {
  routes: readonly string[];
  files: readonly string[];
}

/** The check a Cloudflare site runs in front of everything (see the top of this file). */
export function workerPasswordModule(o: WorkerGateOptions): string {
  if (o.password.iterations > PASSWORD_ITERATIONS)
    throw new PasswordBuildError(
      'The site’s password was kept in a way Cloudflare can’t check. Set it again under Site visibility, then publish again.'
    );
  if (o.guard && o.site) throw new Error('Only a static website on Cloudflare Pages protects some pages of its own.');
  const guard = o.guard ?? null;
  return `${guard ? PAGES_ROUTE_GATE_NOTE : WORKER_GATE_NOTE}${o.site ? `import site from ${JSON.stringify(`./${o.site}`)};\n` : ''}
const LOCK = ${JSON.stringify(o.lock)};
const LOCK_HEADERS = ${JSON.stringify(LOCK_HEADERS)};
const NEXT_MARK = ${JSON.stringify(NEXT_MARK)};
const ERROR_MARK = ${JSON.stringify(ERROR_MARK)};
const COOKIE = ${JSON.stringify(SESSION_COOKIE)};
const SESSION_SECONDS = ${SESSION_SECONDS};
const BASE = ${JSON.stringify(o.base)};
const UNLOCK = BASE + ${JSON.stringify(UNLOCK_PATH)};
const BINDING = ${JSON.stringify(o.binding)};
// The lock page's own files, by the address each is served at: the only ones sent before the check.
const OPEN = new Set(${JSON.stringify(guard ? [] : o.files.map((f) => `${o.base}/${f}`))});
${
  guard
    ? `// Only some pages protected: their routes, and the files that hold their words. Addresses are compared as Pages may
// serve them, whatever their case, slashes doubled or written backwards.
const canonical = (address) => address.replace(/\\\\/g, '/').replace(/\\/{2,}/g, '/').toLowerCase();
// The files sit at the deployment's root, wherever the site's base path puts its links: each is guarded with and
// without it.
const GUARDED_ROUTES = new Set(${JSON.stringify(
        atBoth(
          o.base,
          guard.routes.map((r) => r.replace(/\/+$/, ''))
        )
      )}.map(canonical));
const GUARDED_FILES = new Set(${JSON.stringify(
        atBoth(
          o.base,
          guard.files.map((f) => `/${f}`)
        )
      )}.map(canonical));
// Whether an address (decoded) is one a protected page is served at: its route with or without its trailing slash, its
// page file, its data for client-side navigation, or a file that holds its words.
const guarded = (address) => {
	// A compressed copy beside a file holds the same words.
	const at = canonical(address).replace(/\\.(?:gz|br|zst)$/, '');
	if (GUARDED_FILES.has(at)) return true;
	const route = at.replace(/\\/(?:__data\\.json|index(?:\\.html)?(?:\\.md)?)$/, '').replace(/\\.html$/, '').replace(/\\/+$/, '');
	return GUARDED_ROUTES.has(route);
};
`
    : ''
}// The password's salted PBKDF2-SHA256 hash, and the key sessions are signed with, made for this build.
const PASSWORD = ${JSON.stringify({ iterations: o.password.iterations, salt: o.password.salt, hash: o.password.hash })};
const KEY = ${JSON.stringify(o.key)};
// Nothing a visitor with a session is sent is kept by a shared cache, or used by the browser without asking again.
const PRIVATE = 'private, no-cache';
const PRIVATE_PAGE = 'private, no-store';
// The longest form the unlock address reads.
const FORM_MAX = 8192;
${o.forms ?? ''}
const encoder = new TextEncoder();
const bytes = (value) => {
	const b64 = value.replace(/-/g, '+').replace(/_/g, '/');
	return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
};
const b64url = (buffer) => {
	let raw = '';
	for (const b of new Uint8Array(buffer)) raw += String.fromCharCode(b);
	return btoa(raw).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
};
let signing;
const signingKey = () => (signing ??= crypto.subtle.importKey('raw', bytes(KEY), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
const signed = (payload) => encoder.encode(\`\${payload}|\${BASE || '/'}\`);

// Every session cookie sent: a browser sends one for each path it was set for (another site under the root, say).
const sessions = (request) => {
	const out = [];
	for (const part of (request.headers.get('cookie') ?? '').split(';')) {
		const at = part.indexOf('=');
		if (at > 0 && part.slice(0, at).trim() === COOKIE) out.push(part.slice(at + 1).trim());
	}
	return out.slice(0, 8);
};
const validSession = async (value) => {
	const m = /^v1\\.(\\d{1,12})\\.([A-Za-z0-9_-]{43})$/.exec(value);
	if (!m || Number(m[1]) * 1000 <= Date.now()) return false;
	const mac = bytes(m[2]);
	if (mac.length !== 32 || b64url(mac) !== m[2]) return false;
	return crypto.subtle.verify('HMAC', await signingKey(), mac, signed(\`v1.\${m[1]}\`));
};
const hasSession = async (request) => {
	for (const value of sessions(request)) if (await validSession(value)) return true;
	return false;
};
const sessionCookie = async (request) => {
	const payload = \`v1.\${Math.floor(Date.now() / 1000) + SESSION_SECONDS}\`;
	const mac = b64url(await crypto.subtle.sign('HMAC', await signingKey(), signed(payload)));
	const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
	return \`\${COOKIE}=\${payload}.\${mac}; Path=\${BASE || '/'}; Max-Age=\${SESSION_SECONDS}; HttpOnly; SameSite=Lax\${secure}\`;
};
const rightPassword = async (password) => {
	const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
	const derived = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(PASSWORD.salt), iterations: PASSWORD.iterations }, key, 256));
	const wanted = bytes(PASSWORD.hash);
	// Compared whole, however early they differ.
	let differ = derived.length ^ wanted.length;
	for (let i = 0; i < wanted.length; i++) differ |= derived[i] ^ wanted[i];
	return differ === 0;
};

// Where the visitor was going: an address of this site, under its base path, or its home page.
const within = (next) => {
	if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || /[\\\\\\u0000-\\u001f]/.test(next)) return \`\${BASE}/\`;
	try {
		const url = new URL(next, 'http://site.invalid');
		if (url.origin !== 'http://site.invalid') return \`\${BASE}/\`;
		if (BASE && url.pathname !== BASE && !url.pathname.startsWith(\`\${BASE}/\`)) return \`\${BASE}/\`;
		if (url.pathname === UNLOCK || url.pathname.startsWith('//')) return \`\${BASE}/\`;
		const to = url.pathname + url.search;
		// Short enough to come back in the form, which is read only so far.
		if (to.length <= 2048) return to;
		return url.pathname.length <= 2048 ? url.pathname : \`\${BASE}/\`;
	} catch {
		return \`\${BASE}/\`;
	}
};
const lockPage = (request, next, wrong, status = 401) => {
	const page = LOCK.replace(NEXT_MARK, () => \`name="next" value="\${next.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"\`);
	return new Response(request.method === 'HEAD' ? null : wrong ? page.replace(ERROR_MARK, () => 'data-so-lock-error') : page, { status, headers: LOCK_HEADERS });
};
// At most FORM_MAX bytes of a form, or null when it is longer or not one.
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
			if (size > FORM_MAX) {
				reader.cancel().catch(() => undefined);
				return null;
			}
			chunks.push(value);
		}
	} catch {
		return null;
	}
	const all = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		all.set(chunk, at);
		at += chunk.byteLength;
	}
	return new URLSearchParams(new TextDecoder().decode(all));
};
const unlock = async (request) => {
	if (request.method !== 'POST') return lockPage(request, \`\${BASE}/\`, false, request.method === 'GET' || request.method === 'HEAD' ? 401 : 405);
	const form = await readForm(request);
	const next = within(form?.get('next'));
	const password = form?.get('password');
	const right = typeof password === 'string' && password && password.length <= 1024 ? await rightPassword(password) : false;
	if (!right) return lockPage(request, next, true);
	return new Response(null, { status: 303, headers: { location: next, 'set-cookie': await sessionCookie(request), 'cache-control': 'no-store' } });
};

${
  o.forms && !guard
    ? `// A message to the form handler without a session: refused, as JSON to the form's own code (which asks for it).
const lockedForm = (request) => {
	if ((request.headers.get('accept') ?? '').includes('application/json'))
		return new Response(JSON.stringify({ ok: false, error: { code: 'locked', message: 'This site asks for its password first. Reload the page, then send the message again.' } }), {
			status: 401,
			headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' }
		});
	let back = \`\${BASE}/\`;
	try {
		const from = new URL(request.headers.get('referer') ?? '');
		if (from.origin === new URL(request.url).origin) back = within(from.pathname + from.search);
	} catch {
		// No page to go back to.
	}
	return lockPage(request, back, false);
};

`
    : ''
}// What the site answered, kept private: it may say it can be cached, but not past the password.
const privately = (response, noindex = false) => {
	// A connection the site took over (a WebSocket) is passed on as it is: it carries nothing to cache.
	if (response.status === 101 || response.webSocket) return response;
	const out = new Response(response.body, response);
	const type = (out.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
	// A page is never kept; another file is kept only to be asked for again, past the password, before each use.
	out.headers.set('cache-control', type === 'text/html' || !response.ok ? PRIVATE_PAGE : PRIVATE);
	// Nor may a CDN keep it by a header of its own.
	for (const name of ['cdn-cache-control', 'cloudflare-cdn-cache-control', 'surrogate-control', 'expires']) out.headers.delete(name);
	// A protected page of an open site, kept out of search engines as its page says.
	if (noindex) out.headers.set('x-robots-tag', 'noindex');
	return out;
};

${guard ? routeFetch(o.forms) : siteFetch(o)}`;
}

/** `paths` (each from the root, "/x"), under the base path `base` and, when there is one, without it too. */
const atBoth = (base: string, paths: readonly string[]): string[] => [
  ...new Set([...paths.map((p) => `${base}${p}`), ...(base ? paths : [])])
];

/** The handler of a check in front of a whole site (see the top of this file). */
const siteFetch = (o: WorkerGateOptions) => `export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		let pathname = url.pathname;
		try {
			pathname = decodeURIComponent(pathname);
		} catch {
			// Kept as it was sent: it names no file.
		}
		try {
			// The password is taken only at its own address, before any session is looked at, so it never reaches the site.
			if (url.pathname === UNLOCK) return await unlock(request);
			if (!(await hasSession(request))) {
				if ((request.method === 'GET' || request.method === 'HEAD') && OPEN.has(pathname)) {
					// The file itself, or the lock page: never a redirect or another answer the files give at its address.
					const file = await env[BINDING].fetch(request);
					if (file.ok || file.status === 304) return file;
				}
${
  o.forms
    ? `				// A message to the site's form handler, sent without a session: read no further. The form's own code is told
				// why; a browser that posted the form itself gets the lock page, which leads back to the page it was sent from.
				if (url.pathname === FORM_PATH) return lockedForm(request);
`
    : ''
}				return lockPage(request, within(url.pathname + url.search), false);
			}
		} catch (e) {
			// Anything that goes wrong in the check keeps the visitor out.
			console.error(\`The password check failed, so the visitor was shown the lock page: \${e instanceof Error ? e.message : e}\`);
			return lockPage(request, \`\${BASE}/\`, false);
		}
		return privately(await ${o.site ? 'site.fetch(request, env, ctx)' : `${o.forms ? '(url.pathname === FORM_PATH ? formRoute(request, env) : env[BINDING].fetch(request))' : 'env[BINDING].fetch(request)'}`});
	}
};
`;

/**
 * The handler of a Pages check while only some pages are protected (#5516): any other address goes to the files (or
 * the site's form handler, `forms`) as it was asked, without a session looked at or a header changed; a protected one
 * asks for the password, and is sent privately, kept out of search engines, once it is given.
 */
const routeFetch = (forms: string | undefined) => `export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		let pathname = url.pathname;
		// An address that can't be read is treated as a protected one: it may name one.
		let unread = false;
		try {
			pathname = decodeURIComponent(pathname);
		} catch {
			unread = true;
		}
		let open = false;
		try {
			// The password is taken only at its own address, before any session is looked at, so it never reaches the site.
			if (url.pathname === UNLOCK) return await unlock(request);
			open = !unread && !guarded(pathname);
			if (!open && !(await hasSession(request))) return lockPage(request, within(url.pathname + url.search), false);
		} catch (e) {
			// Anything that goes wrong in the check keeps the visitor out.
			console.error(\`The password check failed, so the visitor was shown the lock page: \${e instanceof Error ? e.message : e}\`);
			return lockPage(request, \`\${BASE}/\`, false);
		}
		if (open) return ${forms ? '(url.pathname === FORM_PATH ? formRoute(request, env) : env[BINDING].fetch(request))' : 'env[BINDING].fetch(request)'};
		return privately(await env[BINDING].fetch(request), true);
	}
};
`;

const unexpected = (what: string) => () =>
  new PasswordBuildError(
    `Password protected is on, but the website’s ${what} is not built as SiteOrigin Builder expects, so the password check could not be added, and nothing was delivered. Try again.`
  );

/** The built not-found page at the root of the pages in `pagesRoot`, or throws. */
async function notFoundPage(pagesRoot: string, fail: () => Error): Promise<string> {
  const html = await fs.readFile(join(pagesRoot, '404.html'), 'utf8').catch(() => null);
  if (html === null) throw fail();
  return html;
}

/**
 * What a static website built in `out` (its pages at its root) from the staged project `project` guards on Cloudflare
 * Pages while only the pages at `routes` are protected (#5516): those routes, and the client files that hold their
 * words, read from the build's server nodes as a Node.js server's are (password-gate.ts guardedClientFiles). Throws
 * PasswordBuildError when a protected page's own script can't be found, so its words are never left open.
 */
export async function pagesRouteGuard(project: string, out: string, routes: readonly string[]): Promise<PagesRouteGuard> {
  const files = await pageClientFiles(join(project, '.svelte-kit', 'output', 'server', 'nodes'), out, routes, unexpected('static website'));
  return { routes: [...routes], files };
}

/**
 * Put the password check in front of the static website built in `out` (its pages at its root) for Cloudflare Pages:
 * PAGES_GATE_FILE beside them, with the site's built-in form handler past it while `forms` (#5509). With `guard`, only
 * some pages are protected (#5516), and the check asks for the password at their addresses alone. Throws
 * PasswordBuildError when the website already has a file Pages would run or route by in its place. Returns the session
 * key, for the export's own checks.
 */
export async function protectPagesSite(
  out: string,
  base: string,
  state: ProjectState,
  password: SitePassword,
  forms = false,
  guard: PagesRouteGuard | null = null
): Promise<{ key: string }> {
  for (const name of PAGES_SERVER_FILES)
    if (await fs.lstat(join(out, name)).catch(() => null))
      throw new PasswordBuildError(
        `Password protected is on, but the website has its own ${name} (in static/), which Cloudflare Pages would run or route by in place of the password check, so nothing was delivered. Remove it from static/, then try again.`
      );
  const proxied = rewriteRule(await fs.readFile(join(out, '_redirects'), 'utf8').catch(() => ''));
  if (proxied) throw rewriteStop(proxied, 'Cloudflare Pages');
  const fail = unexpected('static website');
  const lock = lockPageHtml(state, base, await notFoundPage(out, fail), guard ? 'page' : 'site');
  // Only some pages protected (#5516): the rest of the site, the lock page's own files among it, is sent as it is.
  const files = guard ? [] : await lockPageFiles([out], base, lock, fail);
  const key = randomBytes(32).toString('base64url');
  await fs.writeFile(
    join(out, PAGES_GATE_FILE),
    workerPasswordModule({
      lock,
      files,
      base,
      password,
      key,
      binding: 'ASSETS',
      site: null,
      ...(forms ? { forms: pagesFormRouteJs(base) } : {}),
      ...(guard ? { guard } : {})
    })
  );
  return { key };
}

/**
 * Put the password check in front of the Cloudflare Worker built in `worker` (adapter-cloudflare's
 * `.svelte-kit/cloudflare/worker/`), with its static assets in `assetsRoot` and the site under `base`: its entry is
 * kept as WORKER_SITE_MODULE and replaced, and its wrangler.json runs the Worker before its assets. Throws
 * PasswordBuildError when the build is not adapter-cloudflare's as expected. Returns the session key.
 */
export async function protectWorkerSite(
  worker: string,
  assetsRoot: string,
  base: string,
  state: ProjectState,
  password: SitePassword
): Promise<{ key: string }> {
  const fail = unexpected('Cloudflare Worker');
  const entry = join(worker, 'index.js');
  const settingsFile = join(worker, 'wrangler.json');
  const text = await fs.readFile(entry, 'utf8').catch(() => null);
  let settings: Record<string, unknown> | null = null;
  try {
    const v = JSON.parse(await fs.readFile(settingsFile, 'utf8')) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) settings = v as Record<string, unknown>;
  } catch {
    // Said below.
  }
  if (text === null || isWorkerGate(text) || !settings || settings.main !== 'index.js') throw fail();
  for (const name of [WORKER_SITE_MODULE, `${WORKER_SITE_MODULE}.map`])
    if (await fs.lstat(join(worker, name)).catch(() => null)) throw fail();
  // Workers' static assets read the same rules as Pages, rewrites too.
  const proxied = rewriteRule(await fs.readFile(join(assetsRoot, '_redirects'), 'utf8').catch(() => ''));
  if (proxied) throw rewriteStop(proxied, 'Cloudflare Workers');
  const assets =
    settings.assets && typeof settings.assets === 'object' && !Array.isArray(settings.assets)
      ? (settings.assets as Record<string, unknown>)
      : {};
  const binding = typeof assets.binding === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(assets.binding) ? assets.binding : 'ASSETS';
  const pages = join(assetsRoot, ...base.split('/').filter(Boolean));
  const lock = lockPageHtml(state, base, await notFoundPage(pages, fail));
  const files = await lockPageFiles([pages], base, lock, fail);
  const key = randomBytes(32).toString('base64url');
  const gate = workerPasswordModule({ lock, files, base, password, key, binding, site: WORKER_SITE_MODULE });
  await fs.rename(entry, join(worker, WORKER_SITE_MODULE));
  // Its source map goes with it: it tells the site's own imports from a library's (hosting/cloudflare-workers.ts).
  if (await fs.lstat(`${entry}.map`).catch(() => null)) await fs.rename(`${entry}.map`, join(worker, `${WORKER_SITE_MODULE}.map`));
  await fs.writeFile(entry, gate);
  const written = `${settingsFile}.siteorigin-${process.pid}`;
  await fs.writeFile(written, `${JSON.stringify({ ...settings, assets: { ...assets, binding, run_worker_first: true } }, null, '\t')}\n`);
  await fs.rename(written, settingsFile);
  return { key };
}
