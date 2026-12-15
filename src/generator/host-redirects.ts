/**
 * The hosts' own rules for the old addresses kept working: an HTTP 301 (moved permanently) from each old address
 * straight to where it leads now, which search engines read as the page having moved, or an HTTP 302 for one that is
 * only temporary. Each old address also keeps its
 * page (see generateRedirect), which sends visitors on from any host, but with HTTP 200, as a page that is there.
 *
 * Every static website carries the rules of every host it may be put on (#3101), so a change of host, or a Git build
 * on a host of its own, never needs a setting changed:
 *
 * - `_redirects` (in static/, so a build puts it at the root of the website), one rule per line, read by Cloudflare
 *   Pages (and a Cloudflare Worker's static assets) and Netlify. Each old address gets a forced rule (`301!`) first,
 *   then plain rules: a page's with and without its trailing slash, a file's as it is. Forced, a file's rule also
 *   answers ahead of a file put at its address after the website was exported. Netlify serves a page that is there ahead of a rule unless the rule is forced, matches an
 *   address with or without its trailing slash, and uses the first rule that matches, so the forced rule answers.
 *   Cloudflare ignores a line that doesn't follow its format, the forced status among them, always follows a rule
 *   ahead of any page at the address, and matches the address exactly, so its plain rules give each old address with
 *   its trailing slash and without.
 * - `vercel.json` beside the project's package.json (and at the root of an exported website), Vercel's.
 * - `.htaccess` (in static/), Apache's and LiteSpeed's, the usual cPanel hosting (#2643): each a `RedirectMatch`
 *   anchored to the old address so it never catches the addresses under it, and the site's not-found page as its
 *   `ErrorDocument 404`. Apache matches an address decoded and writes where it leads escaped again, so both are written
 *   decoded; a rule that cannot be written that way (an escaped slash, a quote) is left out, and the export and
 *   Project health name it (unwrittenApacheRules).
 *
 * A publish straight to a host leaves out the other hosts' files it would serve as public files (otherHostsFiles): Cloudflare Pages,
 * Netlify and Vercel never get `.htaccess`, and the author's own web server (Apache) gets neither `_redirects` nor
 * `_headers`. Exports and Git projects keep them all.
 *
 * A file's old address ("/s/brochure.pdf") gets one rule, exactly as it is. It has no page of its own, so the rule is
 * what sends visitors on. Addresses are written as browsers send them (percent-encoded), under the site's sub-path
 * when its public URL has one.
 *
 * The hosts' caching rules go beside them (#1487): `_headers` (Cloudflare Pages and Netlify) and the `headers` of
 * Vercel's `vercel.json` let browsers and the host's CDN keep the files SvelteKit builds into
 * `_app/immutable/` for a year without asking again. The build names each of those files by its contents, so a file
 * that changes gets a new address. Nothing else is: `static/assets/` keeps an author's own file at the name they gave
 * it, and a responsive copy shares its original's hash, so those addresses keep the host's own caching.
 *
 * A website built as a Node.js server (SiteDoc.deployTarget) is not served by these hosts' own static serving, so it
 * gets none of these files: the server answers each old address with the same HTTP 301 or 302 itself, from a route module
 * beside the old address's page (generateRedirectModule), and a file's from the site's server hook
 * (generateSiteHandle).
 */
import { isFileAddress, routeUrl } from '@shared/routes';
import { siteMount } from '@shared/crawler-policy';
import { siteNoindex } from '@shared/seo';
import { notFoundPath } from '@shared/not-found';
import { encodedSuffix, isExternalRedirect, resolveRedirects } from '@shared/redirects';
import type { ProjectState } from '@shared/types';
import type { HostingProviderId } from '@shared/hosting';
import { runsOnNode } from '@shared/deploy-target';
import { derived } from './cache';

/** Where the generated project keeps the rules Cloudflare Pages and Netlify read. */
export const HOST_REDIRECTS_FILE = 'static/_redirects';
/** Where it keeps Vercel's, beside package.json; an exported website has it at its root. */
export const VERCEL_CONFIG_FILE = 'vercel.json';
/** Where it keeps the rules Apache and LiteSpeed read (#2643); a build puts the file at the root of the website. */
export const HTACCESS_FILE = 'static/.htaccess';
/** Where it keeps the caching rules Cloudflare Pages and Netlify read. */
export const HOST_HEADERS_FILE = 'static/_headers';
/**
 * Where a site with a server keeps the headers rule of its served files (#2956): at the project's top, where
 * adapter-cloudflare and adapter-netlify read `_headers` (both refuse one in `static/`) and put it beside the built files.
 */
export const SERVER_HEADERS_FILE = '_headers';
/**
 * The empty file that turns off GitHub Pages' Jekyll build (#1905), which would otherwise leave out every file and
 * folder whose name starts with `_`: `_app/` (the site's scripts, styles and fonts), `_headers` and `_redirects`.
 */
export const NOJEKYLL_FILE = 'static/.nojekyll';
/** How long a browser or CDN may keep a file whose address changes with its contents: a year, never asking again. */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
/** SvelteKit's folder of built files named by their contents (its default `appDir`, `_app`). */
const IMMUTABLE_DIR = '/_app/immutable/';

/** Browser hardening every route of the site gets: none of it changes how a page renders or what it may embed. */
export const BASELINE_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()']
];

/** What a site hidden from search engines as a whole (SiteDoc.noindex) sends with every file, PDFs and images too. */
export const NOINDEX_HEADER: readonly [string, string] = ['X-Robots-Tag', 'noindex'];

/** The headers every route of the site gets: the baseline, and noindex while the whole site is hidden from search. */
export function routeHeaders(site: Parameters<typeof siteNoindex>[0]): ReadonlyArray<readonly [string, string]> {
  return siteNoindex(site) ? [...BASELINE_SECURITY_HEADERS, NOINDEX_HEADER] : BASELINE_SECURITY_HEADERS;
}

/**
 * The rule files at the root of a static website that a publish straight to `provider` leaves out, which that host
 * would serve as public files (see the top of this file): `.htaccess` everywhere but the author's own web server
 * (Apache), which gets neither `_redirects` nor `_headers`. vercel.json goes only to Vercel (deliverVercelConfig).
 */
export function otherHostsFiles(provider: HostingProviderId): string[] {
  return provider === 'web-server' ? ['_redirects', '_headers'] : ['.htaccess'];
}

/** An old address the website keeps, where it sends visitors in the end, and the status that sends them. */
type Rule = { from: string; to: string; suffix: string; status: 301 | 302 };

function redirectRules(state: ProjectState): Rule[] {
  return derived(state, 'redirectRules', (s) =>
    resolveRedirects(s).live.map((r): Rule => ({
      from: r.from,
      to: r.to,
      suffix: encodedSuffix(r.query, r.hash),
      status: r.temporary ? 302 : 301
    }))
  );
}

/** An address as the website has it: under its sub-path, escaped as a browser sends it. */
const publicPath = (mount: string, route: string) => mount + routeUrl(route);

/** Where a rule sends visitors, as the host writes it: another site's address as it is kept. */
const destinationOf = (mount: string, r: Rule) => (isExternalRedirect(r.to) ? r.to : publicPath(mount, r.to) + r.suffix);

/**
 * The paths an old address is asked for at, for a host that matches them exactly: a route with its trailing slash and
 * without, and a file's as it is, the only way its old website answered.
 */
const spellings = (from: string, path: string): string[] => (isFileAddress(from) ? [path] : [path, path.replace(/\/$/, '')]);

/** The longest line Cloudflare Pages reads in `_redirects`: it ignores a longer one. */
const CLOUDFLARE_LINE_MAX = 1000;

/**
 * The old addresses whose rule is too long for Cloudflare Pages, which would leave it out without a word: a long
 * address sent on with the queries and sections of a chain. Empty for a Node.js server.
 */
export function overlongHostRules(state: ProjectState): string[] {
  if (runsOnNode(state.site)) return [];
  const mount = siteMount(state.site);
  return redirectRules(state).flatMap((r) =>
    `${publicPath(mount, r.from)} ${destinationOf(mount, r)} ${r.status}`.length > CLOUDFLARE_LINE_MAX ? [r.from] : []
  );
}

/** What Project health and the export say about one of them. */
export const overlongRuleMessage = (from: string) =>
  `The rule for the old address ${from} is too long for Cloudflare Pages, which leaves it out. Shorten where it sends visitors (its query or section, say) in Site settings, under Redirects.`;

/** The most static rules Cloudflare Pages reads from `_redirects`. */
export const CLOUDFLARE_RULES_MAX = 2000;

/** The rules of the site's `_redirects` (see the top of this file): every old address's forced rule, then its plain ones. */
function hostRedirectLines(state: ProjectState): string[] {
  const rules = redirectRules(state);
  const mount = siteMount(state.site);
  const forced = rules.map((r) => `${publicPath(mount, r.from)} ${destinationOf(mount, r)} ${r.status}!`);
  const plain = rules.flatMap((r) =>
    spellings(r.from, publicPath(mount, r.from)).map((s) => `${s} ${destinationOf(mount, r)} ${r.status}`)
  );
  return [...forced, ...plain];
}

/**
 * How many rules the site's `_redirects` holds while that is more than Cloudflare Pages reads, which would leave the
 * rest out, null otherwise and for a Node.js server. Pages counts each forced rule before it skips it, and skips a line
 * too long to read (overlongHostRules) before counting it.
 */
export function excessHostRules(state: ProjectState): number | null {
  if (runsOnNode(state.site)) return null;
  const count = hostRedirectLines(state).filter((line) => line.length <= CLOUDFLARE_LINE_MAX).length;
  return count > CLOUDFLARE_RULES_MAX ? count : null;
}

// Only format the fixed limit if a project runs over it. This module also loads at launch.
let warning: string | undefined;

/**
 * What Project health and the export say about them: the same however many there are, so an export's note stays open
 * until the list is short enough (destinations.ts noteState).
 */
export function excessRulesMessage() {
  return (warning ??= `The website’s _redirects holds more than the ${CLOUDFLARE_RULES_MAX.toLocaleString('en-US')} rules Cloudflare Pages reads (an old page address takes three, a file’s two), so there it leaves out the old addresses past them. Remove old addresses that no longer matter in Site settings, under Redirects.`);
}

/**
 * The site's `_redirects`, for Cloudflare Pages and Netlify at once (see the top of this file): null while it keeps no
 * old address, and for a Node.js server, which answers its old addresses itself (generateRedirectModule). Rules keep
 * the order the old addresses were kept in.
 */
export function generateHostRedirects(state: ProjectState): string | null {
  if (runsOnNode(state.site)) return null;
  const rules = redirectRules(state);
  if (!rules.length) return null;
  const header = [
    `# Old addresses of this website, each sent on to where it is now with ${redirectKinds(rules)}.`,
    '# Written for Cloudflare Pages and Netlify by SiteOrigin Studio from siteorigin/site.json. Netlify follows the',
    '# first rule that matches, a forced one (301!) ahead of any page there; Cloudflare Pages skips those and reads',
    '# the plain ones after them.'
  ];
  return [...header, ...hostRedirectLines(state)].join('\n') + '\n';
}

/** How the header of a host's rules names the redirects they give. */
const redirectKinds = (rules: Rule[]) =>
  rules.some((r) => r.status === 302) ? 'a permanent (HTTP 301) or temporary (HTTP 302) redirect' : 'a permanent redirect (HTTP 301)';

/** The characters Apache's mod_alias leaves as they are in where a redirect leads; it escapes every other one. */
const APACHE_URL_SAFE = /^[A-Za-z0-9$\-_.+!*'(),:;@&=/~]*$/;
/** What a quoted argument of an Apache directive cannot hold as itself: a quote, a backslash or a control character. */
const APACHE_UNQUOTABLE = /["\\\u0000-\u001f\u007f]/;

/**
 * An escaped path as Apache has it, decoded, or null when decoding would change what it names (an escaped slash, or an
 * escaped ? or # Apache would read as the start of a query or section), it is not valid UTF-8, or it holds what a
 * quoted argument cannot.
 */
function apachePath(path: string): string | null {
  if (/%(2f|3f|23)/i.test(path)) return null;
  try {
    const decoded = decodeURIComponent(path);
    return APACHE_UNQUOTABLE.test(decoded) ? null : decoded;
  } catch {
    return null;
  }
}

/** Text matched as it is by a regular expression: each special character in a class of its own, none needing a backslash but ^ and ]. */
const regexLiteral = (text: string) => text.replace(/[.*+?^${}()|[\]]/g, (c) => (c === '^' || c === ']' ? `\\${c}` : `[${c}]`));

/**
 * The pattern an old address is matched with: the whole decoded path, a route's with or without its trailing slash, a
 * file's exactly. Anchored, so it never sends on the addresses under it as `Redirect` would. Null when Apache can't
 * have it (apachePath).
 */
function apacheSource(mount: string, r: Rule): string | null {
  const path = apachePath(publicPath(mount, r.from));
  if (path === null) return null;
  return isFileAddress(r.from) ? `^${regexLiteral(path)}$` : `^${regexLiteral(path.replace(/\/$/, ''))}/?$`;
}

/**
 * Where a rule leads as `RedirectMatch` writes it: its path decoded, since Apache escapes it again, and its query and
 * section as they are. Apache adds the visitor's query to a destination without one of its own, after any section, so
 * one that names a section gets an empty query ahead of it (a mod_rewrite rule ahead of it carries the visitor's
 * query there instead, apacheSectionRewrite). Another site's address is sent as the Node.js server sends
 * it (nodeRedirectLocation): without the visitor's query, and with a section, an empty one when it names none, so the
 * old link's never carries across. `$` stands for part of the match there, and `&` for all of it on some servers, so
 * both are escaped. Null when Apache would send visitors somewhere else (see apachePath), the address holds a password,
 * or it holds `${`, which Apache reads as a variable of its own configuration before anything else.
 */
function apacheDestination(mount: string, r: Rule): string | null {
  const url = new URL(destinationOf(mount, r), 'https://site.invalid');
  if (url.username || url.password) return null;
  const path = apachePath(url.pathname);
  const site = isExternalRedirect(r.to) ? `${url.protocol}//${url.host}` : '';
  if (path === null || !APACHE_URL_SAFE.test(site)) return null;
  const external = site !== '';
  const text = site + path + (url.search || (external || url.hash ? '?' : '')) + (url.hash || (external ? '#' : ''));
  return APACHE_UNQUOTABLE.test(text) || text.includes('${') ? null : text.replace(/[$&]/g, '\\$&');
}

/** A rule as Apache reads it, or null when Apache can't have it. */
function apacheRule(mount: string, r: Rule): string | null {
  const source = apacheSource(mount, r);
  const target = apacheDestination(mount, r);
  return source === null || target === null ? null : `RedirectMatch ${r.status} "${source}" "${target}"`;
}

/**
 * The mod_rewrite rule written ahead of a `RedirectMatch` that leads to a section of this website with no query of its
 * own (#6496): mod_alias can only add the visitor's query after the section, where the browser drops it, so its rule
 * gives an empty one instead and the referral is lost. mod_rewrite answers first and puts the visitor's query ahead of
 * the section, as the redirect page and the Node.js server do; the `RedirectMatch` stays for a server without it. The
 * old address is matched as `RedirectMatch` matches it (REQUEST_URI is the decoded path), and where it leads is kept as
 * written (NE, which also keeps the # from becoming %23), with `$` and `\` escaped since mod_rewrite reads them in its
 * substitution. A destination holding an escape (a non-ASCII path, say) is left to the `RedirectMatch`, since
 * OpenLiteSpeed decodes one there and would send it unescaped. So is a request holding an escaped ? (%3F) anywhere,
 * which Apache 2.4.60 to 2.4.62 refuse with HTTP 403 when a rewrite gives a query. Null for every other rule, for one
 * Apache can't have (apacheRule), and for a section ending in `&`, which mod_rewrite would drop as the end of the query.
 */
function apacheSectionRewrite(mount: string, r: Rule): string[] | null {
  if (isExternalRedirect(r.to) || apacheRule(mount, r) === null) return null;
  const url = new URL(destinationOf(mount, r), 'https://site.invalid');
  if (url.search || !url.hash || url.hash.endsWith('&') || (url.pathname + url.hash).includes('%')) return null;
  const literal = (text: string) => text.replace(/[\\$]/g, '\\$&');
  return [
    `RewriteCond %{REQUEST_URI} "${apacheSource(mount, r)}"`,
    'RewriteCond %{THE_REQUEST} "!%3f" [NC]',
    `RewriteRule ^ "${literal(url.pathname)}?%{QUERY_STRING}${literal(url.hash)}" [R=${r.status},NE,L]`
  ];
}

/**
 * The old addresses whose rule `.htaccess` leaves out, since Apache would match them or send visitors on differently
 * (see apacheRule). Empty for a Node.js server.
 */
export function unwrittenApacheRules(state: ProjectState): string[] {
  if (runsOnNode(state.site)) return [];
  const mount = siteMount(state.site);
  return redirectRules(state).flatMap((r) => (apacheRule(mount, r) === null ? [r.from] : []));
}

/** What Project health and the export say about one of them. */
export const apacheRuleMessage = (from: string) =>
  `The redirect from the old address ${from} can’t be written as an Apache rule (an escaped slash, question mark or quote in it, say), so .htaccess leaves it out. Change it in Site settings, under Redirects.`;

/**
 * What the export says of the rules a host leaves out: too long for Cloudflare Pages or past the most it reads, or
 * ones Apache can't have.
 */
export function hostRuleMessages(state: ProjectState): string[] {
  const excess = excessHostRules(state);
  return [
    ...overlongHostRules(state).map(overlongRuleMessage),
    ...(excess === null ? [] : [excessRulesMessage()]),
    ...unwrittenApacheRules(state).map(apacheRuleMessage)
  ];
}

/**
 * SiteOrigin Studio's own files in a web server's target folder (src/main/hosting/web-server.ts), as mod_rewrite patterns
 * relative to the folder the `.htaccess` is in, which is that folder: the upload record (`.siteorigin-publish.json`)
 * and its `.part` and `.old` at the root, and each file's `.so-part` and `.so-old` beside it in any folder, named with
 * the upload's 16-hex id, with any path info after them (a host with `AcceptPathInfo On` would serve the file for
 * `/.siteorigin-publish.json/x`). The `.htaccess` answers them 404, so visitors can't list the site or the project through them.
 */
export const UPLOAD_RECORD_PATTERN = '^\\.siteorigin-publish\\.json(\\.(part|old))?(/|$)';
export const UPLOAD_TEMP_PATTERN = '(^|/)\\.[^/]+\\.[0-9a-f]{16}\\.so-(part|old)(/|$)';

/**
 * The site's `.htaccess` (see the top of this file), null for a Node.js server: its home page ahead of
 * an `index.php` left in the folder (an old WordPress site's, which SiteOrigin Studio never deletes, #2659), its not-found page
 * as the 404 error document, under its sub-path when it has one, and a rule for each old address it keeps, in their
 * order. `index.php` stays in the list, so another app's folder below it with only an index.php still opens.
 */
export function generateHtaccess(state: ProjectState): string | null {
  if (runsOnNode(state.site)) return null;
  const mount = siteMount(state.site);
  const lines = [
    '# Written for Apache and LiteSpeed (the usual cPanel hosting) by SiteOrigin Studio from siteorigin/site.json.',
    '',
    '# Each folder opens at its index.html, ahead of an index.php left there by an earlier site.',
    'DirectoryIndex index.html index.php',
    '',
    '# Addresses the website does not have show its not-found page, with HTTP 404.',
    `ErrorDocument 404 ${notFoundPath(mount)}`,
    '',
    "# A parent folder's rewrite rules (an old WordPress site's, sending every missing address to its index.php) are not inherited here, so the line above answers.",
    '<IfModule mod_rewrite.c>',
    '  RewriteEngine On',
    '',
    "  # SiteOrigin Studio's record of the files it uploaded here, and the temporary files an upload leaves while it runs, answer as addresses the website does not have.",
    `  RewriteRule ${UPLOAD_RECORD_PATTERN} - [NC,R=404,L]`,
    `  RewriteRule ${UPLOAD_TEMP_PATTERN} - [NC,R=404,L]`,
    '</IfModule>',
    '',
    siteNoindex(state.site)
      ? '# Baseline browser security and privacy headers for every response, the not-found page too, and the site hidden from search engines.'
      : '# Baseline browser security and privacy headers for every response, the not-found page too.',
    '<IfModule mod_headers.c>',
    ...routeHeaders(state.site).map(([key, value]) => `  Header always set ${key} "${value}"`),
    '',
    '  # Files the build names by their contents, which browsers may keep for a year without asking again (set, not always set: a missing file is never kept).',
    '  <IfModule mod_setenvif.c>',
    `    SetEnvIf Request_URI "^${regexLiteral(mount + IMMUTABLE_DIR)}" siteorigin_immutable`,
    '  </IfModule>',
    `  Header set Cache-Control "${IMMUTABLE_CACHE_CONTROL}" env=siteorigin_immutable`,
    '</IfModule>'
  ];
  const rules = redirectRules(state);
  const written = rules.flatMap((r) => apacheRule(mount, r) ?? []);
  const sections = rules.flatMap((r) => apacheSectionRewrite(mount, r) ?? []);
  if (sections.length)
    lines.push(
      '',
      "# Old addresses that lead to a section of a page, sent on with the visitor's query ahead of the section (the rules below would put it after, where browsers drop it).",
      '<IfModule mod_rewrite.c>',
      ...sections.map((line) => `  ${line}`),
      '</IfModule>'
    );
  if (written.length)
    lines.push(
      '',
      `# Old addresses of this website, each sent on to where it is now with ${redirectKinds(rules)}.`,
      '<IfModule mod_alias.c>',
      ...written.map((line) => `  ${line}`),
      '</IfModule>'
    );
  return lines.join('\n') + '\n';
}

/**
 * The site's `_headers`, which Cloudflare Pages and Netlify read the same way: the built files named by their
 * contents (see the top of this file) cached for a year, under the site's sub-path when it has one.
 */
export function generateHostHeaders(state: ProjectState): string {
  return (
    [
      '# Files the build names by their contents, which browsers and the host may keep for a year without asking again.',
      '# Written for Cloudflare Pages and Netlify by SiteOrigin Studio.',
      `${siteMount(state.site)}${IMMUTABLE_DIR}*`,
      `  Cache-Control: ${IMMUTABLE_CACHE_CONTROL}`,
      '',
      siteNoindex(state.site)
        ? '# Baseline browser security and privacy headers for every route of the site, and the site hidden from search engines.'
        : '# Baseline browser security and privacy headers for every route of the site.',
      `${siteMount(state.site)}/*`,
      ...routeHeaders(state.site).map(([key, value]) => `  ${key}: ${value}`)
    ].join('\n') + '\n'
  );
}

/**
 * The `_headers` of a site with a server (SERVER_HEADERS_FILE): the headers every route of the site gets, for the
 * files the host serves as they are (its prerendered pages, scripts, styles and images). The pages and answers its
 * server makes get the same from the site's server hook (generateSiteHandle), and each adapter adds its own caching
 * rules for the built files named by their contents.
 */
export function generateServerHeaders(state: ProjectState): string {
  return (
    [
      siteNoindex(state.site)
        ? '# Baseline browser security and privacy headers for every file the host serves, and the site hidden from search engines.'
        : '# Baseline browser security and privacy headers for every file the host serves.',
      "# Written for Cloudflare Workers and Netlify by SiteOrigin Studio; the site's server hook sends the same with every page it makes.",
      `${siteMount(state.site)}/*`,
      ...routeHeaders(state.site).map(([key, value]) => `  ${key}: ${value}`)
    ].join('\n') + '\n'
  );
}

/**
 * Whether a file of the author's own at a generated file's path takes its place without a word: one that only tunes
 * caching (#1487) or the host's build (`_headers`, `.nojekyll`), or one host's whole configuration, which every static
 * website carries whatever host it goes to (#3101): `.htaccess`, which an author keeps for their Apache server, and
 * `vercel.json` beside package.json, which configures their Vercel project. A publish straight to Vercel still carries
 * the generated rules (deliverVercelConfig). `_redirects` is never given up that way: Cloudflare Pages and Netlify would
 * then answer an old address as a page that is there.
 */
export function yieldsToOwnFile(path: string): boolean {
  return (
    path === HOST_HEADERS_FILE ||
    path === SERVER_HEADERS_FILE ||
    path === NOJEKYLL_FILE ||
    path === HTACCESS_FILE ||
    path === VERCEL_CONFIG_FILE
  );
}

/** Whether a `vercel.json` only tunes caching, with no redirect in it, so one of the author's own may take its place. */
export function tunesCachingOnly(config: string): boolean {
  try {
    return !Object.hasOwn(JSON.parse(config) as object, 'redirects');
  } catch {
    return false;
  }
}

/**
 * The site's `vercel.json`, null for a Node.js server: the caching rule of `_headers` (see generateHostHeaders), and
 * the HTTP 301 and 302 rules while the site keeps an old address.
 */
export function generateVercelConfig(state: ProjectState): string | null {
  if (runsOnNode(state.site)) return null;
  const rules = redirectRules(state);
  const mount = siteMount(state.site);
  const headers = [
    { source: `${mount}${IMMUTABLE_DIR}(.*)`, headers: [{ key: 'Cache-Control', value: IMMUTABLE_CACHE_CONTROL }] },
    // Under a sub-path the mount's own address, served without a trailing slash, takes the headers too.
    { source: mount ? `${mount}(/.*)?` : '/(.*)', headers: routeHeaders(state.site).map(([key, value]) => ({ key, value })) }
  ];
  if (!rules.length) return JSON.stringify({ headers }, null, '\t') + '\n';
  // Vercel matches the address as given, so each old address has a rule for each way it is asked for (spellings).
  const redirects = rules.flatMap((r) => {
    const source = publicPath(mount, r.from);
    return spellings(r.from, source).map((s) => ({ source: s, destination: destinationOf(mount, r), statusCode: r.status }));
  });
  return JSON.stringify({ headers, redirects }, null, '\t') + '\n';
}
