import type { PageDoc, ProjectState, Collection, EntryDoc, SiteRedirect } from '@shared/types';
import {
  documentAtOwnAddress,
  isParkedRedirect,
  redirectDocument,
  redirectRecords,
  redirectTargetKey,
  resolveRedirects,
  type OverruledRedirect
} from '@shared/redirects';
import { archivePages } from '@shared/archives';
import { findEntry, isDraftEntry, siteEntries } from '@shared/collections';
import { liveShell } from './tree';
import { creditedAuthorIds, projectAuthors } from '@shared/authors';

/** Is the page a draft, left out of the website? The Home page never is, whatever its document says. */
export function isDraftPage(state: ProjectState, page: PageDoc): boolean {
  return page.draft === true && page.id !== state.site.homePageId;
}

/**
 * The site as visitors get it: every draft page and draft entry left out, with the old addresses that lead to one.
 * The old addresses are worked out as the website has them: an old address kept at a draft page's address keeps
 * sending visitors on until the draft is published (#1363), and one leading there goes on through it. Links to a draft
 * resolve as links to a missing page. A site without drafts is returned as it is.
 */
export function publishedState(state: ProjectState): ProjectState {
  const drafts = new Set(
    Object.values(state.pages)
      .filter((p) => isDraftPage(state, p))
      .map((p) => p.id)
  );
  // A damaged entry is never published either.
  const unpublished = (e: EntryDoc | undefined) => !e || typeof e !== 'object' || isDraftEntry(e);
  const entriesOf = (c: Collection | undefined) => (c?.entries && typeof c.entries === 'object' ? c.entries : {});
  const draftEntries = Object.values(state.collections ?? {}).some((c) => Object.values(entriesOf(c)).some(unpublished));
  // A language's own header or footer that only drafts show (shared/shell-languages.ts) is left out with them.
  const shell = liveShell(
    state,
    state.site.pageOrder.flatMap((id) => (Object.hasOwn(state.pages, id) && !drafts.has(id) ? [state.pages[id]] : []))
  );
  if (!drafts.size && !draftEntries && !shell) return state;
  // Each followed to where it ends, so one leading to a draft through other old addresses is left out with it, and kept
  // as leading straight there: what is left of a chain still arrives.
  // One that sends visitors on with a query or a section keeps them, so it names the address rather than what is there.
  const redirects = resolveRedirects(state, 'website').live.flatMap((r): SiteRedirect[] => {
    if (r.page ? drafts.has(r.page.id) : r.entry && unpublished(r.entry.entry)) return [];
    const temporary = {
      ...(r.temporary ? { temporary: true as const } : {}),
      ...(r.rule.oldUrl !== undefined ? { oldUrl: r.rule.oldUrl } : {})
    };
    if (!r.query && !r.hash && r.page) return [{ from: r.from, pageId: r.page.id, ...temporary }];
    if (!r.query && !r.hash && r.entry) return [{ from: r.from, entryId: r.entry.entry.id, ...temporary }];
    // A document's keeps both: its address is its file's, which changes with the file (#6465).
    if (r.asset) return [{ from: r.from, assetId: r.asset.id, ...(r.query || r.hash ? { suffix: r.query + r.hash } : {}), ...temporary }];
    return [
      {
        from: r.from,
        to: r.to + r.query + r.hash,
        ...temporary,
        ...(r.rule.archiveOf !== undefined ? { archiveOf: r.rule.archiveOf } : {}),
        ...(r.rule.archiveOf !== undefined && r.rule.grouping !== undefined ? { grouping: r.rule.grouping } : {})
      }
    ];
  });
  // A redirect from where its document's own file is now stays: the website keeps that file by it (published-files.ts).
  redirects.push(...redirectRecords(state).filter((r) => !isParkedRedirect(r) && !!documentAtOwnAddress(state, r)));
  // An imported old address set aside (#5961) is no redirect of the website, but goes with the project while what it
  // leads to does.
  const parked = redirectRecords(state).filter(isParkedRedirect);
  // One naming a draft's address says what is not published yet, unless a redirect there answers until it is.
  const draftAt = new Set(
    !parked.length
      ? []
      : [
          ...[...drafts].map((id) => state.pages[id].route.toLowerCase()),
          ...siteEntries(state).flatMap((e) => (unpublished(e.entry) ? [e.route.toLowerCase()] : []))
        ]
  );
  for (const r of redirects) draftAt.delete(r.from.toLowerCase());
  for (const r of parked)
    if (
      !(r.to !== undefined && draftAt.has(redirectTargetKey(r.to))) &&
      (r.pageId === undefined || (Object.hasOwn(state.pages, r.pageId) && !drafts.has(r.pageId))) &&
      (r.entryId === undefined || !unpublished(findEntry(state, r.entryId)?.entry)) &&
      (r.assetId === undefined || !!redirectDocument(state, r.assetId))
    )
      redirects.push(r);
  const site = { ...state.site, pageOrder: state.site.pageOrder.filter((id) => !drafts.has(id)), ...(shell ? { shell } : {}) };
  if (redirects.length) site.redirects = redirects;
  else delete site.redirects;
  const collections = !draftEntries
    ? state.collections
    : Object.fromEntries(
        Object.entries(state.collections).map(([id, c]) => {
          const entries = Object.fromEntries(Object.entries(entriesOf(c)).filter(([, e]) => !unpublished(e)));
          const order = c?.settings?.entryOrder;
          const settings = Array.isArray(order)
            ? { ...c.settings, entryOrder: order.filter((e): e is string => typeof e === 'string' && Object.hasOwn(entries, e)) }
            : c?.settings;
          return [id, { ...c, settings, entries }];
        })
      );
  // Its redirects are every one the site keeps, worked out already: those an export delivered for a page that left them
  // among them (see shared/published). Worked out again from the record without the drafts, an address the author sent
  // to a draft would go back to the page it was exported for.
  const { published: _published, ...rest } = state;
  void _published;
  return { ...rest, site, collections, pages: Object.fromEntries(Object.entries(state.pages).filter(([id]) => !drafts.has(id))) };
}

/**
 * The site's redirects as the website it exports has them (#6014): resolveRedirects for the website, with each one a
 * collection's archive page takes the address of only once drafts are left out (one leading to a draft page, which
 * publishedState drops) among the `overruled`, as the generator, working them out again, has it.
 */
export function websiteRedirects(state: ProjectState): ReturnType<typeof resolveRedirects> {
  const first = resolveRedirects(state, 'website');
  const published = publishedState(state);
  if (published === state || (!first.live.length && !first.problems.length)) return first;
  const archives = new Map(archivePages(published).map((a) => [a.route.toLowerCase(), a]));
  const taken = new Set([...first.live, ...first.problems].map((r) => r.from.toLowerCase()).filter((from) => archives.has(from)));
  if (!taken.size) return first;
  const stays = (r: { from: string }) => !taken.has(r.from.toLowerCase());
  const known = new Set(first.overruled.map((o) => o.rule));
  return {
    live: first.live.filter(stays),
    problems: first.problems.filter(stays),
    overruled: [
      ...first.overruled,
      ...redirectRecords(state).flatMap((rule): OverruledRedirect[] =>
        stays(rule) || known.has(rule)
          ? []
          : [{ from: rule.from, rule, by: { kind: 'archive', archive: archives.get(rule.from.toLowerCase())! } }]
      )
    ]
  };
}

/**
 * A published state (`live`, from publishedState) with its author directory as its entries credit it (#4327): an
 * author only a draft or a collection's default names is no one's byline on the website yet, so neither their profile
 * nor the portrait only they show is the website's. A publication or a published-only export leaves them out, and a
 * full export holds that portrait back from its own build, as it does a draft's pictures. `live` itself when every
 * author is credited, as publishedState keeps the whole directory, for everything else that reads the site as published.
 */
export function creditedAuthorsOnly(live: ProjectState): ProjectState {
  const directory = projectAuthors(live);
  const credited = creditedAuthorIds(live);
  if (Object.keys(directory).every((id) => credited.has(id))) return live;
  const { authors: was, ...rest } = live;
  const authors = Object.fromEntries(Object.entries(directory).filter(([id]) => credited.has(id)));
  return { ...rest, ...(was && Object.keys(authors).length ? { authors: { ...was, authors } } : {}) };
}
