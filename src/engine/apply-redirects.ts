/** Redirect operations (`redirect.*`). */
import type { AssetRecord, Collection, ProjectState, SiteRedirect } from '@shared/types';
import type { Op } from '@shared/ops';
import { addressKey, isFileAddress, normalizeOldAddress } from '@shared/routes';
import { publicUrl } from '@shared/public-url';
import { siteEntries, findEntry, isEntryPath, collectionRouteOwner, archiveFolders, archiveRouteOwner } from '@shared/collections';
import {
  isExternalRedirect,
  externalRedirectProblem,
  normalizeExternalRedirect,
  splitRedirectTarget,
  resolveRedirects,
  loopText,
  redirectSourceProblem,
  destinationPath,
  destinationProblem,
  oldUrlOnSite,
  libraryFileAt,
  libraryTarget,
  documentAddress,
  documentSuffixProblem,
  redirectDocument,
  oldAddressNamed,
  redirectRecord,
  redirectTargetKey,
  AT_OLD_ADDRESS
} from '@shared/redirects';
import { RSS_HREF } from '@shared/rss-files';
import { keptOwnerAt } from '@shared/published';
import { isArchiveAddressOf, type EntryAddress } from './collections';
import {
  archivePages,
  authorArchiveAwaiter,
  authorArchiveTail,
  isRetiringArchiveAddress,
  termArchiveAwaiter,
  termArchiveTail
} from '@shared/archives';
import { authorWithSlug, projectAuthors } from '@shared/authors';
import { fail } from './tree';
import type { OpResult } from './apply-types';
import { appendRedirect, dropAddress, isAddressKey, keptPublishedAt, own, redirectIndex, redirectKeys } from './apply-helpers';

// ---------------------------------------------------------------------------
// Redirects the author keeps (Site settings, under Redirects)
// ---------------------------------------------------------------------------

/**
 * An address the author typed for a redirect. Only a path of this site: never another site's ("//host/", "https://"), a
 * query, a section or a backslash, which would name somewhere else once kept. A destination's query and section are split
 * off first (redirectTarget). `details` go with a refusal.
 */
function typedSitePath(input: string, what: string, details?: typeof AT_OLD_ADDRESS): string {
  const text = input.trim();
  if (!text.startsWith('/') || text.startsWith('//'))
    fail(`${what} must be an address of this site starting with "/", such as /old-services/.`, details);
  if (/[?#]/.test(text))
    fail(`${what} cannot hold a query (“?”) or a section (“#”): write only the path, such as /old-services/.`, details);
  if (/\\|%2f|%5c/i.test(text))
    fail(`${what} cannot hold a backslash, or a “/” written as an escape. Separate its parts with “/”.`, details);
  return text;
}

/** The old address the author typed for a redirect, spelled as its visitors ask for it (see normalizeOldAddress). */
const typedOldPath = (input: string): string => normalizeOldAddress(typedSitePath(input, 'The old address', AT_OLD_ADDRESS));

/** What a refusal adds when the address is taken only in another spelling than the one typed (`from`): capitals, or accents typed apart. */
const inOtherSpelling = (from: string, taken: string): string =>
  from === taken ? '' : ` Some hosts read ${from} and ${taken} as one address, so the website can’t keep both.`;

/** Why a redirect can't lead to a library file that is no document. */
const notDocument = (a: AssetRecord): string =>
  `“${a.name}” is not a document. A redirect can lead to a document in Assets, such as a PDF, not to ${a.kind === 'document' ? 'one whose file is damaged' : 'another kind of file there'}.`;

/** Where a redirect from `from` sends visitors, as `op` names it: exactly one page, collection entry, document or address. */
function redirectTarget(
  state: ProjectState,
  op: Op<'redirect.add'> | Op<'redirect.update'>,
  from: string
): Pick<SiteRedirect, 'pageId' | 'entryId' | 'assetId' | 'suffix' | 'to'> {
  const given = [op.pageId, op.entryId, op.assetId, op.to].filter((v) => v !== undefined);
  if (given.length !== 1)
    fail(
      'Choose where the old address sends visitors: a page, a post, a document, or an address (of the site, or another site’s https:// address).'
    );
  if (op.pageId !== undefined) {
    own(state.pages, op.pageId) ?? fail('The page to send visitors to does not exist.');
    return { pageId: op.pageId };
  }
  if (op.entryId !== undefined) {
    // An import adds one for each of its posts, at addresses it made sure are theirs: no walk of every entry for each.
    const found = 'oldUrl' in op && op.oldUrl !== undefined ? findEntry(state, op.entryId) : undefined;
    if (!(found && isEntryPath(found.collection, found.entry)) && !siteEntries(state).some((e) => e.entry.id === op.entryId))
      fail(
        findEntry(state, op.entryId)
          ? 'That post has no page on the website, so nothing can be sent to it.'
          : 'The post to send visitors to does not exist.'
      );
    return { entryId: op.entryId };
  }
  if (op.assetId !== undefined) {
    const named = own(state.assets.assets, op.assetId) ?? fail('The document to send visitors to does not exist.');
    if (!redirectDocument(state, op.assetId)) fail(notDocument(named));
    return { assetId: op.assetId };
  }
  const typed = op.to!.trim();
  // The address a document of the library has now, typed or pasted whole (#6465): kept as the document, so the redirect
  // follows the file that replaces this one.
  const library = libraryTarget(state, typed);
  if (library) {
    if (documentAddress(library.file) === null) fail(notDocument(library.file));
    const bad = documentSuffixProblem(library.suffix);
    if (bad) fail(`${typed}: ${bad}`);
    return { assetId: library.file.id, ...(library.suffix ? { suffix: library.suffix } : {}) };
  }
  if (isExternalRedirect(typed)) {
    const bad = externalRedirectProblem(typed);
    if (bad) fail(`${typed}: ${bad}`);
    const kept = normalizeExternalRedirect(typed);
    // The site's own published address is an address of the site: a loop could not be told from there.
    const own = publicUrl(state.site);
    const ownUrl = own ? new URL(own) : null;
    const under =
      ownUrl &&
      ownUrl.origin === new URL(kept).origin &&
      (ownUrl.pathname === '/' || new URL(kept).pathname.startsWith(ownUrl.pathname.replace(/\/?$/, '/')));
    if (under) fail(`${typed}: That is an address of this site. Type it as an address starting with "/", such as /services/.`);
    return { to: kept };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(typed))
    fail(`${typed}: Another site’s address must start with https://, such as https://shop.example.com/.`);
  const { path, query, hash } = splitRedirectTarget(typed);
  if (/^\/assets\//i.test(path) && isFileAddress(path))
    fail(`Nothing in Assets has the address ${path} now. Choose the document itself, or use the address it has now.`);
  // The site's feed is a file, kept as it is spelled rather than as a page's folder (#3660).
  const route =
    path.toLowerCase() === RSS_HREF ? RSS_HREF : destinationPath(state.site.redirects, typedSitePath(path, 'Where it goes'), from);
  const to = route + query + hash;
  const err = destinationProblem(state.site.redirects, to, from);
  if (err) fail(`${to}: ${err}`);
  if (addressKey(route) === addressKey(from) || oldAddressNamed(path) === from)
    fail(`${from} cannot send visitors to itself. Choose another address.`);
  return { to };
}

/**
 * Whether the redirects as kept, followed from `from` by the addresses they name, can come back round: to `from`, or
 * into any loop. The website follows fewer of them (a page, an entry or an archive at an address ends the way there), so
 * when these can't, its own reading finds no loop either and need not be worked out: a long list of redirects added at
 * once (Import redirects, #4551) is checked without working out every redirect again for each one.
 */
function mayLoop(state: ProjectState, from: string): boolean {
  const list: unknown[] = Array.isArray(state.site.redirects) ? state.site.redirects : [];
  const known = redirectKeys(list);
  // The redirect kept at an address, or 'many' for two (written by hand), where which one the website keeps is its own
  // reading's to say. An address an export delivered for a page that has left it (keptPublishedAddresses) leads to that
  // page, so a way that reaches only one of those ends there. Looked up record by record, never by indexing them all:
  // a long import checks one address a line.
  const at = (key: string): SiteRedirect | 'many' | undefined => {
    if (known) {
      if (known.twice.has(key)) return 'many';
      const i = known.first.get(key);
      return i === undefined ? undefined : (redirectRecord(list[i]) ?? undefined);
    }
    let found: SiteRedirect | undefined;
    for (const item of list) {
      const f = (item as { from?: unknown } | null)?.from;
      if (typeof f !== 'string' || !isAddressKey(f, key)) continue;
      const r = redirectRecord(item);
      if (!r) continue;
      if (found) return 'many';
      found = r;
    }
    return found;
  };
  const seen = new Set<string>();
  for (let key = addressKey(from); ;) {
    if (seen.has(key)) return true;
    seen.add(key);
    const r = at(key);
    if (r === 'many') return true;
    if (!r || r.to === undefined || isExternalRedirect(r.to)) return false;
    key = redirectTargetKey(r.to);
  }
}

/**
 * Refuses a redirect that would never arrive anywhere: one leading to itself, or round a loop of old addresses, as the
 * website has them (one kept at a draft's address included, see resolveRedirects).
 */
function refuseRedirectLoop(state: ProjectState, from: string) {
  if (!mayLoop(state, from)) return;
  const problem = resolveRedirects(state, 'website').problems.find((p) => addressKey(p.from) === addressKey(from));
  if (problem?.kind === 'loop')
    fail(
      `Sending ${from} there would make a loop of old addresses (${loopText(problem.cycle, from)}) that never arrives anywhere. Choose another address.`
    );
  if (problem?.kind === 'self') fail(`${from} would only lead back to itself. Choose another address.`);
}

/**
 * Whether an old address in a collection's author folder leading to an author's archive there (#4339) is on the way
 * from `from` round a loop of the old addresses kept: none is while that archive is there, but one would be once the
 * collection's author pages are off, so the site never keeps one.
 */
function authorAliasLoop(state: ProjectState, from: string): boolean {
  if (!mayLoop(state, from)) return false;
  const list: unknown[] = Array.isArray(state.site.redirects) ? state.site.redirects : [];
  // Only a chain that comes back to an address it has been through, past such an old address.
  const seen = new Set<string>();
  let alias = false;
  for (let key = addressKey(from); ;) {
    if (seen.has(key)) return alias;
    seen.add(key);
    const i = redirectIndex(state, key);
    const r = i >= 0 ? redirectRecord(list[i]) : undefined;
    if (!r || typeof r.to !== 'string' || isExternalRedirect(r.to)) return false;
    const c = r.archiveOf !== undefined ? own(state.collections, r.archiveOf) : undefined;
    const prefix: unknown = c?.settings.route;
    if (typeof prefix === 'string' && authorArchiveTail(prefix, r.from) && authorArchiveTail(prefix, splitRedirectTarget(r.to).path))
      alias = true;
    key = redirectTargetKey(r.to);
  }
}

/** Refuses a redirect that would come back round through an author's old address once the author pages are off. */
function refuseAuthorAliasLoop(state: ProjectState, from: string, to: string | undefined) {
  if (authorAliasLoop(state, from))
    fail(
      `Sending ${from} to ${to ?? 'that page'} could make a loop of old addresses once the author pages are off. Choose another address.`
    );
}

/**
 * Refuses an old address in a collection's author folder leading to anything there but the first page of an author's
 * archive, for an author of the site's directory (a WordPress author's old address, whose profile has another slug
 * here, #4339).
 */
function refuseAuthorPage(state: ProjectState, c: Collection, from: string, to: string) {
  const prefix = c.settings.route;
  if (typeof prefix !== 'string' || !authorArchiveTail(prefix, from)) return;
  const toAuthor = authorArchiveTail(prefix, splitRedirectTarget(to).path);
  if (toAuthor && (toAuthor.page !== 1 || !authorWithSlug(projectAuthors(state), toAuthor.slug)))
    fail(
      `${from} can lead to the ${c.settings.name} collection's index, a category's or tag's archive, or an author's, not another of its pages.`
    );
}

/**
 * The collection whose archive folders hold `from` (it must be `collectionId`), when no archive page is there and none
 * waits for a published post (a term's or an author's with only drafts): an address the archive has given up, such as
 * a renamed or removed term's (#5734), or a later page of the index or an author's once it lists more a page (#6384).
 */
function vacantArchiveAddress(
  state: ProjectState,
  collectionId: string,
  from: string
): { collectionId: string; label: string; index: string } | undefined {
  const owner = archiveRouteOwner(state, from);
  if (owner?.kind !== 'collection' || owner.collectionId !== collectionId) return undefined;
  // Only a term's archive address, or a later page of the index or an author's (#6384): the index's own address and an
  // author's first page are the archive's alone.
  const c = state.collections[collectionId];
  if (typeof c.settings.route !== 'string' || !isRetiringArchiveAddress(c.settings.route, from, archiveFolders(c.settings)))
    return undefined;
  const key = addressKey(from);
  if (archivePages(state).some((p) => addressKey(p.route) === key)) return undefined;
  if (termArchiveAwaiter(state)(collectionId, key, from) || authorArchiveAwaiter(state)(collectionId, key)) return undefined;
  return { collectionId, label: owner.label, index: String(state.collections[collectionId].settings.route) };
}

/**
 * Whether `to` is one of collection `collectionId`'s archive pages: one the website has, or a term's that waits for a
 * published post (see termArchiveAwaiter, which an old address `from` of the same later page waits with).
 */
function leadsToArchiveOf(state: ProjectState, collectionId: string, from: string, to: string | undefined): boolean {
  if (to === undefined || isExternalRedirect(to)) return false;
  const key = redirectTargetKey(to);
  return (
    archivePages(state).some((p) => p.collectionId === collectionId && addressKey(p.route) === key) ||
    !!termArchiveAwaiter(state)(collectionId, key, from)
  );
}

/**
 * Whether collection `collectionId` may keep `r` at `from`, inside its archive folders, as redirect.add has it: an alias
 * of its own where it never generates a page, an author's old address, or a term's the archive has given up.
 */
export function keepsInArchive(state: ProjectState, collectionId: string, r: SiteRedirect, from: string): boolean {
  if (r.archiveOf !== collectionId) return false;
  const c = state.collections[collectionId];
  return (
    !isArchiveAddressOf(c, from) ||
    (typeof c.settings.route === 'string' && authorArchiveTail(c.settings.route, from) !== null) ||
    (!!vacantArchiveAddress(state, collectionId, from) && leadsToArchiveOf(state, collectionId, from, r.to))
  );
}

/**
 * Keep an old address of an imported site the website can't answer now, set aside by its whole address (#5961): one
 * outside the folder the website is published in, say. It comes to its own address once the website can (settleOldUrls).
 */
function redirectAside(state: ProjectState, op: Op<'redirect.add'>, oldUrl: string): OpResult {
  const target = redirectTarget(state, op, oldUrl);
  if (op.archiveOf !== undefined) {
    const c = own(state.collections, op.archiveOf) ?? fail('The collection whose archive the old address leads to does not exist.');
    if (target.to === undefined || !isArchiveAddressOf(c, splitRedirectTarget(target.to).path))
      fail(`${target.to ?? 'That'} is not an address of the ${c.settings.name} collection's archive pages.`);
  }
  const temporary = op.temporary || target.assetId !== undefined ? { temporary: true as const } : {};
  const archiveOf = op.archiveOf !== undefined ? { archiveOf: op.archiveOf } : {};
  appendRedirect(state, { from: oldUrl, custom: true, ...target, ...temporary, ...archiveOf, oldUrl } as SiteRedirect);
  return { from: oldUrl, ...target, ...temporary };
}

/** Keep an old address working: an author's own redirect, refused at an address the site already has. */
export function redirectAdd(state: ProjectState, op: Op<'redirect.add'>): OpResult {
  if (op.oldUrl !== undefined) {
    // One the site keeps already (the same site imported again) stays as it is, wherever the author sent it since.
    const list: unknown = state.site.redirects;
    const was = Array.isArray(list) ? (list as SiteRedirect[]).find((r) => r?.oldUrl === op.oldUrl) : undefined;
    if (was) return { from: was.from };
    if (op.from === op.oldUrl) return redirectAside(state, op, op.oldUrl);
  }
  const from = typedOldPath(op.from);
  if (from === '/') fail('The Home page address cannot send visitors elsewhere.', AT_OLD_ADDRESS);
  const err = redirectSourceProblem(from);
  if (err) fail(`${from}: ${err}`, AT_OLD_ADDRESS);
  const page = Object.values(state.pages).find((p) => addressKey(p.route) === addressKey(from));
  if (page)
    fail(
      `${page.route} is the address of the page “${page.title}”.${inOtherSpelling(from, page.route)} Move the page first, or choose another address.`,
      AT_OLD_ADDRESS
    );
  const owner = collectionRouteOwner(state, from);
  // Imported category aliases within their own archive folder can use paths the collection never generates, and an
  // imported author's old address can sit in its author folder (#4333): an author's archive there takes it back.
  const ownPrefix = owner?.kind === 'collection' ? state.collections[owner.collectionId]?.settings.route : undefined;
  const ownedAlias =
    owner?.kind === 'collection' &&
    owner.collectionId === op.archiveOf &&
    // Read at its key: an archive's address spelled with its accents apart is still that archive's.
    (!isArchiveAddressOf(state.collections[owner.collectionId], addressKey(from)) ||
      (typeof ownPrefix === 'string' && authorArchiveTail(ownPrefix, addressKey(from)) !== null));
  // One in the collection's archive folders where no archive page is, nor will be once a post is published (a renamed
  // or removed term's old address, #5734), may still lead to one of the collection's archive pages: the collection
  // keeps it, as it keeps a renamed term's own (see below).
  const vacant =
    !ownedAlias && owner?.kind === 'collection' && (op.archiveOf === undefined || op.archiveOf === owner.collectionId)
      ? vacantArchiveAddress(state, owner.collectionId, addressKey(from))
      : undefined;
  if (owner && !ownedAlias && !vacant)
    fail(`${owner.route} is the address of ${owner.label}.${inOtherSpelling(from, owner.route)} Choose another address.`, AT_OLD_ADDRESS);
  // One in the author folder leads out of it, or to the first page of an author's archive where no chain of old
  // addresses comes back round (below), so none can loop once the collection's author pages are off.
  const authorAlias = owner?.kind === 'collection' && typeof ownPrefix === 'string' && authorArchiveTail(ownPrefix, from) !== null;
  const asset = libraryFileAt(state, from);
  if (asset) fail(`${from} is the address of “${asset.name}” in Assets. Choose another address.`, AT_OLD_ADDRESS);
  const at = redirectIndex(state, from);
  const kept = at >= 0 ? state.site.redirects![at].from : keptPublishedAt(state, from)?.from;
  if (kept !== undefined)
    fail(`${kept} already sends visitors on.${inOtherSpelling(from, kept)} Change where it goes instead.`, AT_OLD_ADDRESS);
  const target = redirectTarget(state, op, from);
  // No page or entry can be chosen there, so only for an address typed is it about where it goes (#5964).
  if (vacant && !leadsToArchiveOf(state, vacant.collectionId, from, target.to))
    fail(
      `${from} is inside the folders kept for ${vacant.label}, so it can only lead to one of them, such as ${vacant.index}.`,
      target.to === undefined ? AT_OLD_ADDRESS : undefined
    );
  // One leading to a collection's archive page can be the collection's (an import's old category and tag addresses),
  // which follows it when it moves (see SiteRedirect.archiveOf). An archive page's address is never an old address, so
  // it ends a chain there and is no loop.
  let archiveOf: { archiveOf: string } | undefined;
  if (vacant) {
    // An author's later page leads out of the author folder, or to an author's first page, as any address there does.
    if (authorAlias && target.to !== undefined) refuseAuthorPage(state, state.collections[vacant.collectionId], from, target.to);
    archiveOf = { archiveOf: vacant.collectionId };
  } else if (op.archiveOf !== undefined) {
    const c = own(state.collections, op.archiveOf) ?? fail('The collection whose archive the old address leads to does not exist.');
    if (target.to === undefined || !isArchiveAddressOf(c, splitRedirectTarget(target.to).path))
      fail(`${target.to ?? 'That'} is not an address of the ${c.settings.name} collection's archive pages.`);
    if (authorAlias) refuseAuthorPage(state, c, from, target.to);
    archiveOf = { archiveOf: c.settings.id };
  }
  const temporary = op.temporary || target.assetId !== undefined ? { temporary: true as const } : {};
  // The whole address an imported site had it at (#5961), which `from` is on the website as it is published now.
  if (op.oldUrl !== undefined && oldUrlOnSite(state.site, op.oldUrl)?.toLowerCase() !== from.toLowerCase())
    fail(`${from} is not what ${op.oldUrl} is on the website.`);
  const oldUrl = op.oldUrl !== undefined ? { oldUrl: op.oldUrl } : {};
  appendRedirect(state, { from, custom: true, ...target, ...temporary, ...archiveOf, ...oldUrl } as SiteRedirect);
  if (!archiveOf || vacant) refuseRedirectLoop(state, from);
  refuseAuthorAliasLoop(state, from, target.to);
  return { from, ...target, ...temporary };
}

/**
 * Where the redirect the author named is kept: the one written exactly so first (a hand-written one may not be spelled
 * as routes are, beside one that is), else the one at that address as routes spell it.
 */
function namedRedirect(state: ProjectState, input: string): number {
  const list: unknown = state.site.redirects;
  const exact = Array.isArray(list) ? list.findIndex((r) => r?.from === input.trim()) : -1;
  const i = exact >= 0 ? exact : redirectIndex(state, typedOldPath(input));
  if (i < 0) fail(`${input.trim()} is not an old address the site keeps.`);
  return i;
}

/**
 * The address an export delivered for a page that has left it, as the author named it, when the site keeps no
 * redirect of its own there (see shared/published).
 */
function namedKeptAddress(state: ProjectState, input: string): SiteRedirect | undefined {
  const list: unknown = state.site.redirects;
  if (Array.isArray(list) && list.some((r) => r?.from === input.trim())) return undefined;
  const from = typedOldPath(input);
  return redirectIndex(state, from) < 0 ? keptPublishedAt(state, from) : undefined;
}

/**
 * Send an old address somewhere else; it stays the author's own, or recorded by a move, as it was. One an export
 * delivered for a page that has left it becomes a redirect of the site's own, recorded as a move's are.
 */
export function redirectUpdate(state: ProjectState, op: Op<'redirect.update'>, entriesAtStart?: Map<string, EntryAddress>): OpResult {
  const kept = namedKeptAddress(state, op.from);
  if (kept) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), kept];
  const i = kept ? state.site.redirects!.length - 1 : namedRedirect(state, op.from);
  const was = state.site.redirects![i];
  const target = redirectTarget(state, op, was.from);
  // Two records can share a file: one whose address is typed as it was stays with its own document.
  const address = (id: string | undefined) => (id === undefined ? null : documentAddress(redirectDocument(state, id)));
  if (op.to !== undefined && target.assetId !== undefined && address(was.assetId) === address(target.assetId)) target.assetId = was.assetId;
  // An imported address inside its collection's archive folders still belongs to that archive.
  const owner = was.archiveOf === undefined ? undefined : archiveRouteOwner(state, was.from);
  const ownFolder = owner?.kind === 'collection' && owner.collectionId === was.archiveOf;
  if (
    ownFolder &&
    (target.to === undefined || !isArchiveAddressOf(state.collections[owner.collectionId], splitRedirectTarget(target.to).path))
  ) {
    fail(`${was.from} is inside the collection's archive folders. Choose an address in that archive, or remove the redirect.`);
  }
  // A term's old address there, or a later page of the index or an author's, sent somewhere new leads to an archive
  // page that is there or waits for a published post, as a new one must (#5734, #6384).
  const prefix = ownFolder ? state.collections[owner.collectionId].settings.route : undefined;
  const retiring =
    ownFolder &&
    typeof prefix === 'string' &&
    isRetiringArchiveAddress(prefix, was.from, archiveFolders(state.collections[owner.collectionId].settings));
  if (
    ownFolder &&
    retiring &&
    (was.to === undefined || redirectTargetKey(target.to!) !== redirectTargetKey(was.to)) &&
    !leadsToArchiveOf(state, owner.collectionId, was.from, target.to)
  )
    fail(`${was.from} is inside the collection's archive folders. Choose one of its archive pages, or remove the redirect.`);
  // One in the author folder leads out of it, or to an author's archive, as redirect.add has it (#4333, #4339).
  if (ownFolder && target.to !== undefined && (was.to === undefined || redirectTargetKey(target.to) !== redirectTargetKey(was.to)))
    refuseAuthorPage(state, state.collections[owner.collectionId], was.from, target.to);
  const sameArchivePage = target.to !== undefined && was.to !== undefined && redirectTargetKey(target.to) === redirectTargetKey(was.to);
  // One set aside, or left outside the collection's folders by a move (#6384), stays the collection's while it leads to
  // that collection's archive, so a move back takes it along.
  const asideIn = was.archiveOf !== undefined ? own(state.collections, was.archiveOf) : undefined;
  const ownAside = !!asideIn && target.to !== undefined && isArchiveAddressOf(asideIn, splitRedirectTarget(target.to).path);
  const archiveOf =
    was.archiveOf !== undefined && target.to !== undefined && (sameArchivePage || ownFolder || ownAside)
      ? { archiveOf: was.archiveOf }
      : {};
  const temporary = (op.temporary ?? was.temporary) || target.assetId !== undefined ? { temporary: true as const } : {};
  // One a term's rename kept stays its grouping's while it leads into that grouping's archive (#5734).
  const keptPrefix =
    archiveOf.archiveOf !== undefined && Object.hasOwn(state.collections, archiveOf.archiveOf)
      ? state.collections[archiveOf.archiveOf].settings.route
      : undefined;
  const grouping =
    typeof was.grouping === 'string' &&
    typeof keptPrefix === 'string' &&
    target.to !== undefined &&
    termArchiveTail(keptPrefix, splitRedirectTarget(target.to).path, was.grouping) !== null
      ? { grouping: was.grouping }
      : {};
  state.site.redirects![i] = {
    from: was.from,
    ...(was.custom ? { custom: true } : {}),
    ...target,
    ...temporary,
    ...archiveOf,
    ...grouping,
    ...(was.oldUrl !== undefined ? { oldUrl: was.oldUrl } : {})
  } as SiteRedirect;
  // Sent somewhere else, it never goes back to the page an export delivered it for, should this redirect go later.
  const recorded = keptOwnerAt(
    state,
    was.from,
    was.pageId !== undefined ? { pageId: was.pageId } : was.entryId !== undefined ? { entryId: was.entryId } : undefined
  );
  const same = recorded && ('pageId' in recorded ? target.pageId === recorded.pageId : target.entryId === recorded.entryId);
  if (!same) dropAddress(state, was.from, recorded);
  // For the rest of the batch it is an old address of the entry it now sends visitors to, or of none.
  if (target.entryId === undefined) forgetEntryAddress(entriesAtStart, was.from);
  else entriesAtStart?.set(addressKey(was.from), { entryId: target.entryId, old: true });
  refuseRedirectLoop(state, was.from);
  refuseAuthorAliasLoop(state, was.from, target.to);
  return { from: was.from, ...target, ...temporary };
}

/** An address the batch began with as an old address of an entry's, forgotten as one: it keeps nothing for it later. */
function forgetEntryAddress(entriesAtStart: Map<string, EntryAddress> | undefined, address: string) {
  const key = addressKey(address);
  if (entriesAtStart?.get(key)?.old) entriesAtStart.delete(key);
}

/**
 * Stop keeping an old address working. One an export delivered for a page stays gone however the page leaves it later
 * (an undone move, say), until this is undone.
 */
export function redirectRemove(state: ProjectState, input: string, entriesAtStart?: Map<string, EntryAddress>): OpResult {
  const kept = namedKeptAddress(state, input);
  if (kept) {
    dropAddress(
      state,
      kept.from,
      kept.pageId !== undefined ? { pageId: kept.pageId } : kept.entryId !== undefined ? { entryId: kept.entryId } : undefined
    );
    // Removed, it is no old address of an entry's for the rest of the batch: an entry passing through it keeps nothing.
    forgetEntryAddress(entriesAtStart, kept.from);
    return { from: kept.from };
  }
  const i = namedRedirect(state, input);
  const [gone] = state.site.redirects!.splice(i, 1);
  if (!state.site.redirects!.length) delete state.site.redirects;
  dropAddress(
    state,
    gone.from,
    keptOwnerAt(
      state,
      gone.from,
      gone.pageId !== undefined ? { pageId: gone.pageId } : gone.entryId !== undefined ? { entryId: gone.entryId } : undefined
    )
  );
  forgetEntryAddress(entriesAtStart, gone.from);
  return { from: gone.from };
}
