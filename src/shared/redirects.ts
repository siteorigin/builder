/**
 * Old addresses kept working (SiteDoc.redirects), worked out as the website has them: where each one finally sends
 * visitors, and what keeps one from sending them anywhere.
 *
 * An old address is a page's or a file's as another website, or an earlier version of this one, had it
 * ("/été-au-port/", "/s/brochure.pdf"), kept as visitors' bookmarks spell it (normalizeOldAddress). Only a page's that no
 * disk could take for another's gets a page of its own (isFolderAddress): the host's rules, or the website's own Node.js
 * server, send the others on.
 *
 * A redirect names a page or a collection entry by ID, so it follows that one's later moves, a document of the library
 * by ID (`assetId`, #6465), so it follows the files that one is given later, or another address of the
 * site (`to`). Such an address can be another old address, so one redirect can lead through others (a chain), back to
 * itself (a loop), or to an address nothing has. A chain is followed to its end, so every old address sends visitors
 * straight to where they will land; a loop, and an address that leads nowhere, sends them nowhere and is left out.
 *
 * An address of the site can also be the site's feed (`/rss.xml`, #3660), where a WordPress site's old `/feed/` leads:
 * the end of the way while the website has its feed (siteFeedGap), and waiting for it (`pending`) until then.
 *
 * An address of the site is looked up by its path alone (splitRedirectTarget): a query or section after it goes with
 * the visitor. Along a chain the last query named wins, and so does the last section, and one temporary redirect makes
 * the whole way temporary.
 */
import {
  archivePages,
  authorArchiveAwaiter,
  authorArchiveTail,
  archiveTerms,
  isLaterIndexPage,
  isTermArchiveAddress,
  termArchiveAwaiter,
  type ArchivePage
} from './archives';
import { projectAuthors } from './authors';
import { archiveFolders, isDraftEntry, keptPublishedAddresses, siteEntries, type SiteEntry } from './collections';
import {
  addressKey,
  fileAddressProblem,
  isFileAddress,
  normalizeOldAddress,
  normalizeRoute,
  oldPageAddressProblem,
  readablePath,
  validateRoute,
  validateSegment
} from './routes';
import { RSS_HREF, siteFeedGap } from './rss-files';
import { publicUrl, siteMount } from './public-url';
import type { AssetRecord, PageDoc, ProjectState, SiteDoc, SiteRedirect } from './types';

/**
 * The details of a refusal that is about the old address, so a form says it at that field (#5964): the words alone do
 * not tell, as an address refused as the old one reads the same as one refused as where it goes.
 */
export const AT_OLD_ADDRESS = { redirectField: 'from' } as const;

/** The most old addresses a chain names on the way (`via`); `hops` counts them all. */
export const VIA_SHOWN = 10;

/**
 * An old address kept working, with the address visitors end up at and what is there: a page, a collection entry the
 * site has a page for, a document of the library, or (none of them) a page of a collection's archive. `rule` is the redirect as the documents keep it,
 * `via` the first old addresses a chain passes through on the way, in order (at most VIA_SHOWN), and `hops` how many it
 * passes through in all. `to` is the address without the query (`query`, "?…" or "") and section (`hash`, "#…" or "")
 * an address of the site sends visitors on with; another site's `to` is whole. `temporary` is true when the redirect,
 * or any it leads through, is.
 */
export type LiveRedirect = {
  from: string;
  to: string;
  query: string;
  hash: string;
  temporary: boolean;
  title: string;
  rule: SiteRedirect;
  via: string[];
  hops: number;
} & (
  | { page: PageDoc; entry?: undefined; asset?: undefined }
  | { entry: SiteEntry; page?: undefined; asset?: undefined }
  | { asset: AssetRecord; page?: undefined; entry?: undefined }
  | { page?: undefined; entry?: undefined; asset?: undefined }
);

/**
 * Why an old address sends visitors nowhere, or not straight there: it leads to itself (`self`), into a loop of old
 * addresses (`loop`, with the addresses that go round), to an address the site does not have (`missing`, with that
 * address), to one that is not an address of the site at all (`invalid`, which Project health names with the
 * redirect), or through other old addresses (`chain`, which still works: the website goes straight to the end). One a
 * collection keeps for its archive (`archiveOf`) that leads to a term's archive only drafts are filed under, or to an
 * author's archive only drafts credit (#4339), waits for it (`pending`, with that address): the website leaves it out
 * until a post there is published, and that is no fault.
 * So does one leading to the site's feed (RSS_HREF) while the website has none yet (siteFeedGap).
 */
export type RedirectProblem =
  | { kind: 'self'; from: string }
  | { kind: 'loop'; from: string; cycle: string[] }
  | { kind: 'missing'; from: string; to: string }
  | { kind: 'pending'; from: string; to: string }
  | { kind: 'invalid'; from: string }
  | { kind: 'chain'; from: string; via: string[]; hops: number; to: string; temporary?: true };

/**
 * A redirect the website leaves out since its old address is in use (#6014), with what has the address: a page, a
 * collection entry (a draft one keeps its address too, though visitors find nothing there), a collection's archive page
 * or a file of the library. It stays kept, and sends visitors on again once nothing else has its address.
 */
export type OverruledRedirect = { from: string; rule: SiteRedirect; by: AddressHolder };
export type AddressHolder =
  | { kind: 'page'; page: PageDoc }
  | { kind: 'entry'; entry: SiteEntry; draft: boolean }
  | { kind: 'archive'; archive: ArchivePage }
  | { kind: 'file'; file: AssetRecord };

/** What has an address, as a sentence names it: “Services”, the “City” archive of Posts, page 2 of the index of Posts. */
export function holderName(state: ProjectState, by: AddressHolder): string {
  if (by.kind === 'page') return `“${by.page.title}”`;
  if (by.kind === 'entry') return `“${by.entry.entry.title}”`;
  if (by.kind === 'file') return `the file “${by.file.name}”`;
  const { collectionId, term, authorId, page } = by.archive;
  const collection = state.collections[collectionId];
  const of = collection?.settings?.name || collectionId;
  const label = term
    ? (archiveTerms(collection, term.taxonomy).find((t) => t.id === term.id)?.label ?? term.id)
    : authorId !== undefined
      ? (projectAuthors(state)[authorId]?.name ?? authorId)
      : undefined;
  const series = label === undefined ? `the index of ${of}` : `the “${label}” archive of ${of}`;
  return page > 1 ? `page ${page} of ${series}` : series;
}

/**
 * A loop of old addresses as it reads from `from`, back round to where it started ("/a/ → /b/ → /a/"): starting at
 * `from` when it is one of them.
 */
export function loopText(cycle: string[], from: string): string {
  const i = cycle.findIndex((f) => addressKey(f) === addressKey(from));
  const round = i > 0 ? [...cycle.slice(i), ...cycle.slice(0, i)] : cycle;
  return [...round, round[0]].join(' → ');
}

/**
 * Why `to` cannot be where a redirect sends visitors, or null: Home ("/"), the site's feed (RSS_HREF), or an address
 * spelled as routes are. It may be deeper than a page can be, since a category archive's later pages are
 * (/blog/category/news/page/2/). One no route can spell ("/été/") is another old address to go on through.
 */
export function redirectTargetProblem(to: string): string | null {
  if (isExternalRedirect(to)) return externalRedirectProblem(to);
  const { path, query, hash } = splitRedirectTarget(to);
  return (path === RSS_HREF || isOldSpelling(path) ? null : routeTargetProblem(path)) ?? suffixProblem(query, hash);
}

/** Whether `path` is a page's old address no page of this website could have ("/été/", "/a b/", "/old_name/", "/Blog/"). */
const isOldSpelling = (path: string): boolean => routeTargetProblem(path) !== null && oldPageAddressProblem(path) === null;

/**
 * The old address `path`, typed as where a redirect goes, names when it is none a page could have, as the site would keep
 * it ("/%C3%A9t%C3%A9" is "/été/"); null for any other, which is this website's and spelled as its pages are.
 */
export function oldAddressNamed(path: string): string | null {
  const old = normalizeOldAddress(path);
  return !isFileAddress(old) && isOldSpelling(old) ? old : null;
}

/**
 * The old address `path`, typed as where the redirect at `from` goes, names, when `redirects` keep it and no page could
 * have it ("/été/"); or the one that redirect already goes to, kept there or not, so changing anything else about it
 * never sends it to another place. Null for any other.
 */
function keptOldAddress(redirects: unknown, path: string, from?: string): string | null {
  const old = oldAddressNamed(path);
  const named = (r: { from?: unknown; to?: unknown } | null | undefined) =>
    r?.from === old || (r?.from === from && typeof r?.to === 'string' && splitRedirectTarget(r.to).path === old);
  return old !== null && Array.isArray(redirects) && redirects.some(named) ? old : null;
}

/**
 * The address `path`, typed as where the redirect at `from` goes, is kept as: one of this website, spelled as its pages
 * are ("/Our Services" is "/our-services/"), unless it names an old address the redirect goes on through (keptOldAddress).
 */
export function destinationPath(redirects: unknown, path: string, from?: string): string {
  return keptOldAddress(redirects, path, from) ?? normalizeRoute(path);
}

/**
 * Why `to`, an address of this site spelled as destinationPath has it, cannot be where the redirect at `from` is sent, or
 * null: as redirectTargetProblem says, and one no page could have ("/old_menu/") only when it is such an old address.
 */
export function destinationProblem(redirects: unknown, to: string, from?: string): string | null {
  const { path } = splitRedirectTarget(to);
  const route = path === RSS_HREF || keptOldAddress(redirects, path, from) !== null ? null : routeTargetProblem(path);
  return route ?? redirectTargetProblem(to);
}

/**
 * An address of the site a redirect sends visitors to, in its parts: the path, which names what is there, then the
 * query ("?…") and the section ("#…") that go with the visitor, each "" when it has none. Another site's address is
 * whole in `path`.
 */
export function splitRedirectTarget(to: string): { path: string; query: string; hash: string } {
  if (isExternalRedirect(to)) return { path: to, query: '', hash: '' };
  const [, path, query = '', hash = ''] = /^([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/.exec(to)!;
  return { path, query, hash };
}

/** What a redirect sends visitors to without its query and section, in lowercase: the address it leads to, as looked up. */
export const redirectTargetKey = (to: string): string => addressKey(splitRedirectTarget(to).path);

/** A query and section as a browser sends them: letters of other alphabets escaped, escapes already there kept. */
export function encodedSuffix(query: string, hash: string): string {
  if (!query && !hash) return '';
  const url = new URL(`https://x.invalid/${query}${hash}`);
  return url.search + url.hash;
}

/**
 * Why a query and section cannot follow an address of this site, or null: held to what another site's address may
 * hold, since a host writes them into the same rule.
 */
function suffixProblem(query: string, hash: string): string | null {
  if (!query && !hash) return null;
  if (query === '?') return 'Nothing follows the “?”. Write the query after it, such as ?term=annual, or remove it.';
  if (hash === '#') return 'Nothing follows the “#”. Write the section’s name after it, such as #pricing, or remove it.';
  const rest = query + hash;
  if (/[\s\u0000-\u001f\u007f\\<>"'`]/.test(rest))
    return 'What follows “?” or “#” cannot hold spaces, quotes, “<”, “>” or backslashes. Write a space as %20.';
  if (/%(?![0-9a-f]{2})/i.test(rest)) return 'A “%” after “?” or “#” must start an escape, such as %20. Write a percent sign as %25.';
  let decoded = rest;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    return 'What follows “?” or “#” has an escape that spells no character.';
  }
  if (/[:*()$]/.test(rest + decoded))
    return 'What follows “?” or “#” cannot hold ":", "*", "(", ")" or "$", which the website’s host reads as part of a rule.';
  // Each on its own: along a chain one redirect's query joins another's section (see publishedState), which must pass too.
  if ([encodedSuffix(query, ''), encodedSuffix('', hash)].some((part) => new TextEncoder().encode(part).length > MAX_EXTERNAL_BYTES))
    return 'The query or section is too long. Shorten it.';
  return null;
}

/** The longest external address a redirect may send visitors to, as kept: short enough for a host's rule (Cloudflare Pages ignores a line over 1000 characters). */
export const MAX_EXTERNAL_BYTES = 450;

/** Whether `to` names another site (an `https://` address) rather than an address of this one. */
export const isExternalRedirect = (to: string): boolean => /^https:\/\//i.test(to);

/**
 * Why `to` cannot be another site's address a redirect sends visitors to, or null: a plain `https://` address with a
 * host, no sign-in details, no spaces or control characters, short enough, and nothing a host would read as part of a
 * rule (`:name`, `*`, `(`, `)`, `$`).
 */
export function externalRedirectProblem(to: string): string | null {
  const reason = 'Another site’s address must be a full https:// address, such as https://shop.example.com/.';
  if (/[\s\u0000-\u001f\u007f\\<>"'`]/.test(to)) return reason;
  let url: URL;
  try {
    url = new URL(to);
  } catch {
    return reason;
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || /(^|\.)\.|\.\./.test(url.hostname)) return reason;
  if (new TextEncoder().encode(url.href).length > MAX_EXTERNAL_BYTES) return 'That address is too long. Choose a shorter one.';
  const rest = url.pathname + url.search + url.hash;
  // Read as typed and as decoded, since a host decodes before it looks for placeholders.
  let decoded = rest;
  try {
    decoded = decodeURIComponent(rest);
  } catch {
    // An address that does not decode is left to the host as it is.
  }
  if (/[:*()$]/.test(rest + decoded))
    return 'That address cannot hold ":", "*", "(", ")" or "$" after the site name, which the website’s host reads as part of a rule. Choose another.';
  return null;
}

/** An external address as it is kept: as the browser reads it ("https://Shop.Example.com" is "https://shop.example.com/"). */
export const normalizeExternalRedirect = (to: string): string => new URL(to).href;

/** Why `to` cannot be an address of this site a redirect sends visitors to, or null. */
function routeTargetProblem(to: string): string | null {
  if (to === '/') return null;
  if (!to.startsWith('/') || !to.endsWith('/')) return validateRoute(to);
  const segments = to.slice(1, -1).split('/');
  return segments.length <= 4
    ? validateRoute(to)
    : (validateRoute(`/${segments.slice(0, 4).join('/')}/`) ??
        segments
          .slice(4)
          .map(validateSegment)
          .find((e) => e !== null) ??
        null);
}

/**
 * Why `from` cannot be an old address kept working, or null: Home ("/") never is, and otherwise it is held to what a
 * host can be given (oldPageAddressProblem), not to how this website spells its pages' addresses. It may be as deep as
 * an address a redirect leads to, since a category archive's later pages are (/blog/category/news/page/2/), and a
 * collection that moves keeps those working (#1548). A file's address has rules of its own (fileAddressProblem);
 * whether a file of the library is there is the project's to say (libraryFileAt).
 */
export function redirectSourceProblem(from: string): string | null {
  if (from === '/') return 'The Home page address cannot send visitors elsewhere.';
  if (isFileAddress(from)) return from.slice(1).split('/').length > MAX_SOURCE_DEPTH ? tooDeep : fileAddressProblem(from);
  // The website keeps a page at each one, in a folder per part of it: never more parts than an archive page has.
  if (from.slice(1, -1).split('/').length > MAX_SOURCE_DEPTH) return tooDeep;
  // Nor longer than a page's address can be, so its folder fits where file systems allow.
  if (new TextEncoder().encode(from).length > MAX_SOURCE_BYTES) return 'An old address is too long. Choose a shorter one.';
  return oldPageAddressProblem(from);
}

/**
 * The folder an old site served a grouping's archives from, as its author writes it (#6198): a path from the old site's own
 * address (`neighbourhood`, `/blog/area/`), its slashes at either end let go of and a browser's escapes read. Whether it
 * can be one is archiveFolderProblem's to say.
 */
export const oldArchiveFolder = (written: string): string =>
  normalizeOldAddress(`/${written.trim().replace(/^\/+|\/+$/g, '')}/`).slice(1, -1);

/** Why `folder` (oldArchiveFolder) can't be one of an old site's, wherever that was installed, or null. The planner checks its whole address. */
export const archiveFolderProblem = (folder: string): string | null =>
  folder ? redirectSourceProblem(`/x-${folder}/x/`) : 'Write the folder alone, such as topics.';

/**
 * The library file the website serves at `address` (a picture's smaller copies included), compared as case-insensitive
 * file systems do. An old address there would take the file's place, so none is kept at one.
 */
export function libraryFileAt(state: Partial<Pick<ProjectState, 'assets'>>, address: string): AssetRecord | undefined {
  if (!/^\/assets\//i.test(address)) return undefined;
  const at = `static${address}`.toLowerCase();
  return Object.values(state.assets?.assets ?? {}).find((a) =>
    [a?.file, ...(a?.variants ?? []).map((v) => v.file)].some((f) => typeof f === 'string' && f.toLowerCase() === at)
  );
}

/** The address the website serves a library document at, or null for a file that is none (or a damaged record of one). */
export const documentAddress = (a: AssetRecord | undefined): string | null =>
  a?.kind === 'document' && typeof a.file === 'string' && /^static\/assets\/[^/]/.test(a.file) ? a.file.slice('static'.length) : null;

/** Whether `r` is sent as temporary (302): one to a document always is, as a browser keeps where a permanent one led (#6465). */
export const isTemporaryRedirect = (r: SiteRedirect): boolean => r.temporary === true || r.assetId !== undefined;

/** The document `r` leads to, where that document's own file is at the old address now and answers there itself. */
export function documentAtOwnAddress(state: Partial<Pick<ProjectState, 'assets'>>, r: SiteRedirect): AssetRecord | undefined {
  const a = r.assetId === undefined ? undefined : redirectDocument(state, r.assetId);
  return a && addressKey(documentAddress(a)!) === addressKey(r.from) ? a : undefined;
}

/** The library document `assetId` names, when a redirect can lead to it. */
export function redirectDocument(state: Partial<Pick<ProjectState, 'assets'>>, assetId: string): AssetRecord | undefined {
  const all = state.assets?.assets ?? {};
  const a = Object.hasOwn(all, assetId) ? all[assetId] : undefined;
  return documentAddress(a) === null ? undefined : a;
}

/**
 * The library file that `to`, typed or pasted as where a redirect goes, is the address of now (#6465): its path, or a
 * full address under the site's own public URL, with the query and section after it (`suffix`). A redirect to a document
 * keeps the document, not this address, which its next file changes.
 */
export function libraryTarget(
  state: Pick<ProjectState, 'site'> & Partial<Pick<ProjectState, 'assets'>>,
  to: string
): { file: AssetRecord; suffix: string } | null {
  const { path, query, hash } = splitRedirectTarget(pastedDestination(state.site, to.trim()));
  const file = libraryFileAt(state, readablePath(path));
  return file ? { file, suffix: query + hash } : null;
}

/** Why `suffix` cannot follow a document's address, or null: it is a query and a section, as any address may end in. */
export function documentSuffixProblem(suffix: string): string | null {
  const { path, query, hash } = splitRedirectTarget(suffix);
  return path ? 'Only a query (“?”) or a section (“#”) can follow a document’s address.' : suffixProblem(query, hash);
}

/** The most parts an old address has: a collection's at its deepest (three) and a category archive's later page under it (four more). */
export const MAX_SOURCE_DEPTH = 7;

/** What an old address with more parts than that is told. */
const tooDeep = `An old address can be at most ${MAX_SOURCE_DEPTH} levels deep.`;

/** The most bytes an old address has: more than any page's address (four parts of at most 120 bytes) or archive page's. */
export const MAX_SOURCE_BYTES = 512;

/** Where a redirect leads, followed to the end. */
type Outcome =
  | {
      ok: true;
      to: string;
      query: string;
      hash: string;
      temporary: boolean;
      title: string;
      via: string[];
      hops: number;
      page?: PageDoc;
      entry?: SiteEntry;
      asset?: AssetRecord;
    }
  | { ok: false; kind: 'self' | 'invalid' }
  | { ok: false; kind: 'loop'; cycle: string[] }
  | { ok: false; kind: 'missing' | 'pending'; to: string };

/**
 * What a visitor carries from `rule`, an old address that leads on to another, to the end `end`: the query and section
 * named last, and temporary if any step is. Another site's address keeps only its own.
 */
function carried(rule: SiteRedirect, end: { to: string; query: string; hash: string; temporary: boolean }) {
  const temporary = end.temporary || rule.temporary === true;
  if (isExternalRedirect(end.to)) return { temporary };
  const own = splitRedirectTarget(rule.to!);
  return { temporary, query: end.query || own.query, hash: end.hash || own.hash };
}

/** A redirect as the documents keep it, if it names an old address and exactly one place it leads to. */
export function redirectRecord(item: unknown): SiteRedirect | null {
  if (!item || typeof item !== 'object') return null;
  const r = item as { from?: unknown; pageId?: unknown; entryId?: unknown; assetId?: unknown; suffix?: unknown; to?: unknown };
  if (typeof r.from !== 'string' || (r.suffix !== undefined && (r.assetId === undefined || typeof r.suffix !== 'string'))) return null;
  const targets = [r.pageId, r.entryId, r.assetId, r.to].filter((t) => t !== undefined);
  return targets.length === 1 && typeof targets[0] === 'string' ? (item as SiteRedirect) : null;
}

/**
 * Why an entry can't have had `at` as its old address, or null: a page's may be deeper than an address of the website's
 * own can be (see redirectSourceProblem), as the dated permalink of a site installed in a folder is (#5961).
 */
export const oldEntryAddressProblem = (at: string): string | null =>
  at === '/' || isFileAddress(at) ? validateRoute(at) : redirectSourceProblem(at);

/**
 * The path of an old site's whole address (SiteRedirect.oldUrl), from its host's root, or null when it is not one: an
 * http(s) address with a path, and no sign-in details, query or section. Read as people read it, not percent-encoded.
 */
export function oldUrlPath(oldUrl: unknown): string | null {
  const path = typeof oldUrl === 'string' ? /^https?:\/\/[^/?#\s]+(\/[^?#]+)$/i.exec(oldUrl)?.[1] : undefined;
  if (path === undefined) return null;
  try {
    const url = new URL(oldUrl as string);
    return url.username || url.password ? null : decodeURI(path);
  } catch {
    return null;
  }
}

/**
 * The website's own address for an old site's whole address, on a website published in the folder `mount` (siteMount):
 * its path without that folder, taken off once, so one of the same name inside it stays. Null for one outside it. The
 * folder is matched as it is spelled, as hosts and the import match it (onWebsite); what is left is spelled as routes
 * are, and a file's as it is.
 */
export function oldUrlUnder(mount: string, oldUrl: unknown): string | null {
  const path = oldUrlPath(oldUrl);
  if (path === null || (mount && !path.startsWith(`${mount}/`))) return null;
  const at = path.slice(mount.length);
  return isFileAddress(at) ? at : at.toLowerCase();
}

/** The website's own address for an old site's whole address, or null for one outside the folder it is published in. */
export const oldUrlOnSite = (site: Pick<SiteDoc, 'baseUrl'>, oldUrl: unknown): string | null => oldUrlUnder(siteMount(site), oldUrl);

/**
 * Whether an imported old address is set aside (SiteRedirect.oldUrl): the website has no address of its own for it now,
 * so it is kept by its whole address, which is no route, and the website leaves it out.
 */
export const isParkedRedirect = (r: { from?: unknown; oldUrl?: unknown } | null | undefined): boolean =>
  typeof r?.oldUrl === 'string' && r.from === r.oldUrl;

/** What is left of a redirect whose address the website now has something of its own at: an imported one, set aside. */
export const withoutAddress = <T extends SiteRedirect>(r: T): T[] => (r.oldUrl === undefined ? [] : [{ ...r, from: r.oldUrl }]);

/** Why an imported old address is set aside, in the words a sentence about it ends with. */
export function parkedReason(site: Pick<SiteDoc, 'baseUrl'>, r: Pick<SiteRedirect, 'oldUrl'>): string {
  const at = oldUrlOnSite(site, r.oldUrl);
  if (at === null) return `outside ${siteMount(site)}/, where the website is published`;
  return redirectSourceProblem(at) && at !== '/'
    ? `${at} can’t be an address of the website`
    : `${at} is in use on the website, or this would lead back to it`;
}

/**
 * The redirects the site keeps: as the documents keep them, damaged ones left out, in their order, then each address an
 * export delivered for a page that has left it since (keptPublishedAddresses, #1382).
 */
export function redirectRecords(state: Pick<ProjectState, 'site'> & Partial<ProjectState>): SiteRedirect[] {
  const list: unknown = state.site?.redirects;
  const stored = Array.isArray(list) ? list.flatMap((r) => redirectRecord(r) ?? []) : [];
  return state.published && state.pages ? [...stored, ...keptPublishedAddresses(state as ProjectState)] : stored;
}

/**
 * Where old addresses are worked out for: the editor's `preview`, where every page holds its address, or the `website`,
 * where a draft page holds none. There an old address kept at a draft's address keeps sending visitors on until the
 * draft is published, and one leading to that address goes on through it.
 */
export type RedirectView = 'preview' | 'website';

/**
 * The redirects the website keeps, by their old address in lowercase (as case-insensitive file systems compare them),
 * with where each one leads by itself (`step`), what the website has at an address besides a redirect (`placeAt`) and
 * the drafts it keeps back by address (`draftAt`): what resolveRedirects follows every chain with, and traceRedirect
 * one address's. A page or entry always wins its route, and the first redirect kept at an address wins it.
 */
function redirectGraph(state: ProjectState, view: RedirectView, list: SiteRedirect[]) {
  const draftPage = (p: PageDoc) => p.draft === true && p.id !== state.site.homePageId;
  // The pages holding their addresses, and in the website's view the drafts apart, where visitors are never sent.
  const holders = view === 'website' ? Object.values(state.pages).filter((p) => !draftPage(p)) : Object.values(state.pages);
  const draftAt = new Map(
    view === 'website' ? Object.values(state.pages).flatMap((p) => (draftPage(p) ? [[addressKey(p.route), p] as const] : [])) : []
  );
  // An entry a draft page's address hid (a hand-edited clash) has its page on the website.
  const entries = siteEntries(view === 'website' ? { ...state, pages: Object.fromEntries(holders.map((p) => [p.id, p])) } : state);
  const entryById = new Map(entries.map((e) => [e.entry.id, e]));
  const pageAt = new Map(holders.map((p) => [addressKey(p.route), p]));
  const entryAt = new Map(entries.map((e) => [addressKey(e.route), e]));
  // A collection's archive pages, by address: places an address can lead to, worked out only when one might. Archive
  // pages never depend on redirects to other addresses, so working them out here never comes back round.
  let archives: Map<string, { route: string; title: string; archive: ArchivePage }> | undefined;
  // Only an address under a collection's own can be one of its archive pages: any other never needs them worked out.
  const prefixes = Object.values(state.collections ?? {}).flatMap((c) =>
    typeof c?.settings?.route === 'string' ? [addressKey(c.settings.route)] : []
  );
  const archiveAt = (key: string) => {
    if (!prefixes.some((p) => key.startsWith(p))) return undefined;
    archives ??= new Map(
      archivePages(state).map((p) => [
        addressKey(p.route),
        { route: p.route, title: state.collections[p.collectionId]?.settings?.name ?? p.route, archive: p }
      ])
    );
    return archives.get(key);
  };
  // A term's archive that waits for a published post, worked out only when a redirect leads nowhere else.
  let awaited: ReturnType<typeof termArchiveAwaiter> | undefined;
  // An author's archive that waits for a published post crediting them (#4339), the same way.
  let awaitedAuthor: ReturnType<typeof authorArchiveAwaiter> | undefined;
  const retiringAddressOf = (collectionId: string, at: string) => {
    const settings = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId]?.settings : undefined;
    return (
      typeof settings?.route === 'string' &&
      (isTermArchiveAddress(settings.route, at, archiveFolders(settings)) || isLaterIndexPage(settings.route, at))
    );
  };
  // So does a hand-kept one of those leading to a later page of an author's archive; an author's own old addresses lead
  // on through each other (#4339).
  const laterAuthorPageOf = (collectionId: string, at: string) => {
    const route = Object.hasOwn(state.collections ?? {}, collectionId) ? state.collections[collectionId]?.settings?.route : undefined;
    return typeof route === 'string' && (authorArchiveTail(route, at)?.page ?? 1) > 1;
  };
  const awaitsArchive = (collectionId: string, at: string, from: string) =>
    !!(awaited ??= termArchiveAwaiter(state))(collectionId, at, from) ||
    !!(awaitedAuthor ??= authorArchiveAwaiter(state))(collectionId, at);
  // Whether the website has its feed, worked out only when a redirect leads there.
  let feed: boolean | undefined;
  /**
   * What the website has at an address (lowercase) besides a redirect: a page, a collection entry or an archive page.
   * A draft at an archive page's address is kept back, and the archive page is what the website has there.
   */
  const placeAt = (at: string): { to: string; title: string; page?: PageDoc; entry?: SiteEntry; archive?: ArchivePage } | undefined => {
    const page = pageAt.get(at);
    const entry = entryAt.get(at);
    const archive = (page && !draftPage(page)) || (entry && !isDraftEntry(entry.entry)) ? undefined : archiveAt(at);
    if (page && !(archive && draftPage(page))) return { to: page.route, title: page.title, page };
    if (entry && !(archive && isDraftEntry(entry.entry))) return { to: entry.route, title: entry.entry.title, entry };
    if (archive) return { to: archive.route, title: archive.title, archive: archive.archive };
    return undefined;
  };
  /** What has an old address in place of the redirect `r` kept there: a page or entry always, an archive page where `r` leads to an address or a document. */
  const holderOf = (key: string, r: SiteRedirect): AddressHolder | undefined => {
    const file = libraryFileAt(state, r.from);
    if (file) return { kind: 'file', file };
    const toPlace = r.pageId !== undefined || r.entryId !== undefined;
    if (!pageAt.has(key) && !entryAt.has(key) && (toPlace || !archiveAt(key))) return undefined;
    const place = placeAt(key)!;
    if (place.page) return { kind: 'page', page: place.page };
    if (place.entry) return { kind: 'entry', entry: place.entry, draft: isDraftEntry(place.entry.entry) };
    return { kind: 'archive', archive: place.archive! };
  };
  // The redirects kept, by their old address as disks that fold names compare them (addressKey).
  const rules = new Map<string, SiteRedirect>();
  // Those left out since something else has their address.
  const overruled: OverruledRedirect[] = [];
  for (const r of list) {
    const key = addressKey(r.from);
    if (redirectSourceProblem(r.from) || rules.has(key)) continue;
    // One that leads to a page, an entry or a document that is gone holds nothing, as it always has.
    if (r.pageId !== undefined && !Object.hasOwn(state.pages, r.pageId)) continue;
    if (r.entryId !== undefined && !entryById.has(r.entryId)) continue;
    if (r.assetId !== undefined && !redirectDocument(state, r.assetId)) continue;
    const by = holderOf(key, r);
    if (by) overruled.push({ from: r.from, rule: r, by });
    else rules.set(key, r);
  }
  /** Where one redirect leads by itself: somewhere, nowhere, or on to another old address (`next`). */
  const step = (key: string): Outcome | { next: string } => {
    const r = rules.get(key)!;
    const own = { query: '', hash: '', temporary: isTemporaryRedirect(r), via: [], hops: 0 };
    if (r.pageId !== undefined)
      return { ok: true, ...own, to: state.pages[r.pageId].route, title: state.pages[r.pageId].title, page: state.pages[r.pageId] };
    if (r.entryId !== undefined) {
      const entry = entryById.get(r.entryId)!;
      return { ok: true, ...own, to: entry.route, title: entry.entry.title, entry };
    }
    if (r.assetId !== undefined) {
      const asset = redirectDocument(state, r.assetId)!;
      const suffix = r.suffix ?? '';
      if (documentSuffixProblem(suffix)) return { ok: false, kind: 'invalid' };
      const { query, hash } = splitRedirectTarget(suffix);
      return { ok: true, ...own, query, hash, to: documentAddress(asset)!, title: asset.name, asset };
    }
    const to = r.to;
    if (redirectTargetProblem(to)) return { ok: false, kind: 'invalid' };
    // Another site's address is the end: nothing here can lead on from it.
    if (isExternalRedirect(to)) return { ok: true, ...own, to, title: to };
    const { path, query, hash } = splitRedirectTarget(to);
    Object.assign(own, { query, hash });
    const at = addressKey(path);
    if (at === key) return { ok: false, kind: 'self' };
    // The site's feed is a file no old address can be (it is reserved), so the way ends there, once there is one.
    if (path === RSS_HREF) {
      feed ??= siteFeedGap(state) === null;
      return feed ? { ok: true, ...own, to: RSS_HREF, title: 'RSS feed' } : { ok: false, kind: 'pending', to };
    }
    // Each is there only as it is spelled: "/BLOG/" is no page's address, and an old one in other capitals is another.
    const place = placeAt(at);
    if (place?.to === path) return { ok: true, ...own, ...place };
    // A collection's own old address leading to the address of one of its terms' archive pages, or of a later page of
    // its index (#6384), ends there, never on through another old address the collection keeps at it (#5734): that one
    // is for whatever had the address before, a term renamed since or a page the series gave up. It waits for the page while the archive waits for a published post, and leads
    // nowhere while the archive has no such page. A redirect of the author's own there is followed as any other.
    if (
      r.archiveOf !== undefined &&
      rules.get(at)?.archiveOf === r.archiveOf &&
      (retiringAddressOf(r.archiveOf, at) || (laterAuthorPageOf(r.archiveOf, at) && retiringAddressOf(r.archiveOf, key)))
    )
      return { ok: false, kind: awaitsArchive(r.archiveOf, at, r.from) ? 'pending' : 'missing', to };
    if (rules.get(at)?.from === path) return { next: at };
    // The website has nothing at a draft's address: a redirect ending there is left out with it (see publishedState).
    const draft = draftAt.get(at);
    if (draft?.route === path) return { ok: true, ...own, to: draft.route, title: draft.title, page: draft };
    // A term's archive the collection will have once a post filed under it is published (a draft's, from an import).
    // Or an author's archive, once a post crediting the author is (an import's WordPress author's old address).
    return r.archiveOf !== undefined && awaitsArchive(r.archiveOf, at, r.from)
      ? { ok: false, kind: 'pending', to }
      : { ok: false, kind: 'missing', to };
  };
  return { rules, overruled, step, placeAt, draftAt, draftPage };
}

/**
 * Every old address the website keeps working, followed to where it sends visitors, with what keeps the others from
 * working, and those something else has the address of now (`overruled`, #6014). One that is not a valid route, or that
 * leads to a page, entry or document that is gone, is left out without a problem (Project health names those already): a page or
 * entry always wins its route, and the first redirect kept at an address wins it. One leading to another address or a document is
 * overruled at the address of a collection's archive page, which is what the website has there. Drafts are places like
 * any other here: the website leaves out the redirects that end at one (see publishedState). In the `website` view a draft page wins no route.
 */
export function resolveRedirects(
  state: ProjectState,
  view: RedirectView = 'preview'
): { live: LiveRedirect[]; problems: RedirectProblem[]; overruled: OverruledRedirect[] } {
  const list = redirectRecords(state);
  if (!list.length) return { live: [], problems: [], overruled: [] };
  const { rules, overruled, step } = redirectGraph(state, view, list);
  const outcomes = new Map<string, Outcome>();
  const from = (key: string) => rules.get(key)!.from;
  /** Follows `start` to its end without recursing, so however long a chain is, it is walked once. */
  const follow = (start: string): Outcome => {
    const walk: string[] = [];
    const onWalk = new Map<string, number>();
    let key = start;
    let end: Outcome;
    for (;;) {
      const known = outcomes.get(key);
      if (known) {
        end = known;
        break;
      }
      const at = onWalk.get(key);
      if (at !== undefined) {
        // Round in a loop: every address in it goes nowhere, and so does every one leading into it.
        const cycle = walk.slice(at).map(from);
        for (const k of walk.slice(at)) outcomes.set(k, { ok: false, kind: 'loop', cycle });
        walk.length = at;
        end = { ok: false, kind: 'loop', cycle };
        break;
      }
      const s = step(key);
      if (!('next' in s)) {
        outcomes.set(key, s);
        end = s;
        break;
      }
      onWalk.set(key, walk.length);
      walk.push(key);
      key = s.next;
    }
    // Back along the walk: each one goes where the next one does, through it.
    for (let i = walk.length - 1; i >= 0; i--) {
      const hop = from(key);
      const next = rules.get(key)!;
      key = walk[i];
      // Only the first few are named, so a chain however long takes as little room per address.
      end = end.ok
        ? { ...end, ...carried(rules.get(key)!, end), via: [hop, ...end.via.slice(0, VIA_SHOWN - 1)], hops: end.hops + 1 }
        : end.kind === 'loop' || end.kind === 'missing' || end.kind === 'pending'
          ? end
          : end.kind === 'self'
            ? { ok: false, kind: 'loop', cycle: [hop] }
            : { ok: false, kind: 'missing', to: next.to ?? next.from };
      outcomes.set(key, end);
    }
    return end;
  };
  const live: LiveRedirect[] = [];
  const problems: RedirectProblem[] = [];
  for (const [key, rule] of rules) {
    const o = follow(key);
    const source = rule.from;
    if (!o.ok) {
      problems.push(
        o.kind === 'loop'
          ? { kind: 'loop', from: source, cycle: o.cycle }
          : o.kind === 'missing' || o.kind === 'pending'
            ? { kind: o.kind, from: source, to: o.to }
            : { kind: o.kind, from: source }
      );
      continue;
    }
    if (o.hops)
      problems.push({
        kind: 'chain',
        from: source,
        via: o.via,
        hops: o.hops,
        to: o.to + o.query + o.hash,
        ...(o.temporary ? { temporary: true as const } : {})
      });
    const base = {
      from: source,
      to: o.to,
      query: o.query,
      hash: o.hash,
      temporary: o.temporary,
      title: o.title,
      rule,
      via: o.via,
      hops: o.hops
    };
    live.push(o.page ? { ...base, page: o.page } : o.entry ? { ...base, entry: o.entry } : o.asset ? { ...base, asset: o.asset } : base);
  }
  return { live, problems, overruled };
}

/**
 * Old addresses kept working, each followed to the page, entry or archive page it sends visitors to, in the order they
 * were kept (see shared/redirects.ts). One that a page or an entry uses now, that is not a valid route, whose page or
 * entry is gone, or that leads to itself, into a loop or nowhere, is left out: a page or entry always wins its route.
 */
export function liveRedirects(state: ProjectState): LiveRedirect[] {
  return resolveRedirects(state).live;
}

/**
 * The redirects that send visitors to the page `pageId`, in the order they are kept (#5939): those kept for it, those
 * naming its address, and those leading to one of these through other old addresses. Followed as the website has them,
 * so one kept at a draft's address leads where it did before the draft. One naming "/" is the address's, not the Home
 * page's: whatever page is Home next takes it.
 */
export function redirectsToPage(state: ProjectState, pageId: string): SiteRedirect[] {
  const list = redirectRecords(state);
  const leads = new Set(list.filter((r) => r.pageId === pageId));
  const at = new Set([...leads].map((r) => addressKey(r.from)));
  const isHome = pageId === state.site.homePageId;
  const ends = resolveRedirects(state, 'website').live.filter((r) => r.page?.id === pageId && r.rule.to !== undefined);
  // Nearest first, so the address each one leads to has been looked at.
  for (const r of ends.sort((a, b) => a.hops - b.hops))
    if (r.hops ? at.has(redirectTargetKey(r.rule.to!)) : !isHome) {
      leads.add(r.rule);
      at.add(addressKey(r.from));
    }
  return list.filter((r) => leads.has(r));
}

/** The path of a full address within the site, with its query and section, when it is under the site's public URL. */
function ownPath(site: Pick<SiteDoc, 'baseUrl'>, url: URL): string | null {
  const base = publicUrl(site);
  if (!base) return null;
  const own = new URL(base);
  if (own.origin !== url.origin) return null;
  const mount = own.pathname.replace(/\/+$/, '');
  if (mount && url.pathname !== mount && !url.pathname.startsWith(`${mount}/`)) return null;
  return `${url.pathname.slice(mount.length) || '/'}${url.search}${url.hash}`;
}

/**
 * A full address pasted for an old one (https://old.example.com/about/?p=1) as the old address it stands for: its path,
 * with any query or section, and within the site's sub-path when it is an address of the site's own public URL. Anything
 * else is returned as it is.
 */
export function oldAddressPath(site: Pick<SiteDoc, 'baseUrl'>, text: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
  try {
    const url = new URL(text);
    return ownPath(site, url) ?? `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return text;
  }
}

/**
 * An old address as its field shows what was typed or pasted there: a full address as oldAddressPath has it, its
 * browser's escapes decoded to be read, while that still names the same address (a "%25" in one is a "%" of its own,
 * and stays as it came). Anything else is returned as it is.
 */
export function shownOldAddress(site: Pick<SiteDoc, 'baseUrl'>, text: string): string {
  const address = oldAddressPath(site, text);
  if (address === text) return text;
  const { path, query, hash } = splitRedirectTarget(address);
  const readable = readablePath(path);
  return `${normalizeOldAddress(readable) === normalizeOldAddress(path) ? readable : path}${query}${hash}`;
}

/** Where a pasted redirect sends visitors: an address of the site's own public URL as the site's address, else as it is. */
export function pastedDestination(site: Pick<SiteDoc, 'baseUrl'>, to: string): string {
  if (!/^https?:\/\//i.test(to)) return to;
  try {
    const url = new URL(to);
    // An address with sign-in details stays as typed, for the engine to refuse.
    return url.username || url.password ? to : (ownPath(site, url) ?? to);
  } catch {
    return to;
  }
}

/** One redirect on the way from an address (traceRedirect): its old address, where it sends visitors as it is kept, and how. */
export type TraceHop = {
  from: string;
  /** Where this redirect sends visitors: the page's, entry's or document's address now, or the address it names, with any query or section. */
  to: string;
  /** The page's, entry's or document's title, when it names one. */
  title?: string;
  temporary: boolean;
};

/**
 * Where an address ends up on the website (traceRedirect): somewhere visitors see (a page, an entry, an archive page, the
 * feed, another site), at a draft the website leaves out, or nowhere: nothing at the address, a loop of old addresses,
 * an address nothing has (`missing`), one waiting for a published post or the feed (`pending`), or one the site can't
 * have (`invalid`). A file of the library (`file`) is served as it is; so is one the generator writes for the website
 * (the sitemap, robots.txt, a collection's feed), which createRedirectTracer (generator/redirect-trace.ts) answers.
 */
export type TraceEnd =
  | { kind: 'page'; to: string; title: string; page: PageDoc; draft: boolean }
  | { kind: 'entry'; to: string; title: string; entry: SiteEntry; draft: boolean }
  | { kind: 'archive' | 'feed' | 'external'; to: string; title: string }
  /** A file of the library, or one the generator writes for the website (`generated`, its title what it is: "sitemap"). */
  | { kind: 'file'; to: string; title: string; generated?: true }
  | { kind: 'missing' | 'pending' | 'invalid'; to: string }
  | { kind: 'loop'; cycle: string[] }
  /** Nothing at the address; `otherwise`, what the site has there in other capitals, which is another address. */
  | { kind: 'none'; otherwise?: string }
  /** A full address on the site's own host but outside its public URL's sub-path: not the website's to answer. */
  | { kind: 'outside'; base: string };

/**
 * An address followed on the website as a visitor would ask for it: `path` as looked up, the `query` and `hash` they
 * asked with, every redirect on the way in order (`hops`), and the end. Where they land (`landing`), when they land
 * anywhere through a redirect, carries the query and the section the last redirect naming one names, else their own
 * (another site's address carries neither), and the website sends them there in one redirect, temporary (302) when any
 * on the way is (`temporary`).
 */
export type RedirectTrace = {
  path: string;
  query: string;
  hash: string;
  hops: TraceHop[];
  end: TraceEnd;
  landing?: string;
  temporary: boolean;
};

/**
 * Where `input` (an address of the site, or a full https:// address of it or of an old site, whose path is taken)
 * leads on the website, hop by hop, with the same rules resolveRedirects follows: a page's address without its final
 * "/" is its address. It is looked up exactly as spelled, capitals and accents included, as the hosts' rules, the server
 * and most hosts' files are: an address spelled otherwise is another one. Null when it is no address at all.
 */
export const traceRedirect = (state: ProjectState, input: string): RedirectTrace | null => createTracer(state)(input);

/** traceRedirect for many addresses of one project state, whose pages, entries and redirects are indexed only once. */
export function createTracer(state: ProjectState): (input: string) => RedirectTrace | null {
  let graph: ReturnType<typeof redirectGraph> | undefined;
  return (input) => traceIn(state, () => (graph ??= redirectGraph(state, 'website', redirectRecords(state))), input);
}

function traceIn(state: ProjectState, graph: () => ReturnType<typeof redirectGraph>, input: string): RedirectTrace | null {
  const typed = input.trim();
  if (!typed) return null;
  const base = publicUrl(state.site);
  if (base && /^https?:\/\//i.test(typed)) {
    try {
      const url = new URL(typed);
      const own = new URL(base);
      if (url.origin === own.origin && ownPath(state.site, url) === null)
        return { path: url.pathname, query: url.search, hash: url.hash, hops: [], end: { kind: 'outside', base }, temporary: false };
    } catch {
      // Not an address: looked up as typed below.
    }
  }
  const text = oldAddressPath(state.site, typed);
  // A full address that is no address at all (https://) names nothing to look up.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
  const [, rawPath, query = '', hash = ''] = /^([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/.exec(text.startsWith('/') ? text : `/${text}`)!;
  let path = readablePath(rawPath || '/');
  if (!isFileAddress(path) && !path.endsWith('/')) path += '/';
  const { rules, step, placeAt, draftAt, draftPage } = graph();
  const lower = addressKey(path);
  // What is there is found without its capitals or however its accents are spelled, and answers only at its own spelling.
  const held = rules.get(lower)?.from ?? placeAt(lower)?.to ?? draftAt.get(lower)?.route;
  const key = held === path ? lower : `\0${path}`;
  const asEnd = (place: { to: string; title: string; page?: PageDoc; entry?: SiteEntry; asset?: AssetRecord }): TraceEnd =>
    place.asset
      ? { kind: 'file', to: place.to, title: place.title }
      : place.page
        ? { kind: 'page', to: place.to, title: place.title, page: place.page, draft: draftPage(place.page) }
        : place.entry
          ? { kind: 'entry', to: place.to, title: place.title, entry: place.entry, draft: isDraftEntry(place.entry.entry) }
          : isExternalRedirect(place.to)
            ? { kind: 'external', to: place.to, title: place.title }
            : place.to === RSS_HREF
              ? { kind: 'feed', to: place.to, title: place.title }
              : { kind: 'archive', to: place.to, title: place.title };
  const trace = { path, query, hash, hops: [] as TraceHop[], temporary: false };
  if (!rules.has(key)) {
    const place = placeAt(key);
    if (place) return { ...trace, end: asEnd(place) };
    if (path === RSS_HREF && siteFeedGap(state) === null) return { ...trace, end: { kind: 'feed', to: RSS_HREF, title: 'RSS feed' } };
    const draft = draftAt.get(key);
    if (draft) return { ...trace, end: { kind: 'page', to: draft.route, title: draft.title, page: draft, draft: true } };
    const file = libraryFileAt(state, path);
    if (file) return { ...trace, end: { kind: 'file', to: path, title: file.name } };
    return { ...trace, end: { kind: 'none', ...(held !== undefined && held !== path ? { otherwise: held } : {}) } };
  }
  const hops: TraceHop[] = [];
  const seen = new Map<string, number>();
  let at = key;
  let end: TraceEnd;
  for (;;) {
    const was = seen.get(at);
    if (was !== undefined) {
      end = { kind: 'loop', cycle: hops.slice(was).map((h) => h.from) };
      break;
    }
    seen.set(at, hops.length);
    const r = rules.get(at)!;
    const s = step(at);
    const named =
      r.pageId !== undefined
        ? { to: state.pages[r.pageId].route, title: state.pages[r.pageId].title }
        : r.entryId !== undefined && 'ok' in s && s.ok && s.entry
          ? { to: s.entry.route, title: s.entry.entry.title }
          : r.assetId !== undefined
            ? {
                to: `${documentAddress(redirectDocument(state, r.assetId))}${r.suffix ?? ''}`,
                title: redirectDocument(state, r.assetId)!.name
              }
            : { to: r.to ?? '' };
    hops.push({ from: r.from, ...named, temporary: isTemporaryRedirect(r) });
    if ('next' in s) {
      at = s.next;
      continue;
    }
    end = s.ok
      ? asEnd(s)
      : s.kind === 'self'
        ? { kind: 'loop', cycle: [r.from] }
        : s.kind === 'loop'
          ? { kind: 'loop', cycle: s.cycle }
          : s.kind === 'missing' || s.kind === 'pending'
            ? { kind: s.kind, to: s.to }
            : { kind: 'invalid', to: hops[hops.length - 1].to };
    break;
  }
  const temporary = hops.some((h) => h.temporary);
  const lands = end.kind === 'page' || end.kind === 'entry' ? !end.draft : ['archive', 'feed', 'external', 'file'].includes(end.kind);
  let landing: string | undefined;
  if (lands && 'to' in end) {
    if (end.kind === 'external') landing = end.to;
    else {
      // The last query, and the last section, a redirect on the way names wins; else the visitor's own goes along.
      const named = hops.map((h) => splitRedirectTarget(h.to));
      const q = named.reduce((found, n) => n.query || found, '');
      const h = named.reduce((found, n) => n.hash || found, '');
      // Under the site's sub-path, as the website's own links and redirects have it.
      landing = siteMount(state.site) + end.to + (q || query) + (h || hash);
    }
  }
  return { ...trace, hops, end, temporary, ...(landing !== undefined ? { landing } : {}) };
}
