import type { PageDoc, ProjectState, Collection, EntryDoc, SiteRedirect } from '@shared/types';
import { resolveRedirects } from '@shared/redirects';
import { isDraftEntry } from '@shared/collections';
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
 * resolve as links to a missing page. Its author directory holds only the authors its entries credit, and no collection
 * names a default author for new posts (publishedAuthors). A site without drafts, whose directory is all credited, is
 * returned as it is.
 */
export function publishedState(state: ProjectState): ProjectState {
  return publishedAuthors(publishedContent(state));
}

/**
 * `live` with its author directory as its entries credit it (#4327), and no collection's default author for new posts:
 * an author only a draft or a default names is no one's byline on the website yet, so neither their profile nor the
 * portrait only they show is the website's (a publication or a published-only export leaves them out, and a full
 * export holds that portrait back from its own build as it does a draft's pictures). `live` itself when nothing goes.
 */
function publishedAuthors(live: ProjectState): ProjectState {
  const settingsOf = (c: Collection | undefined) => (c?.settings && typeof c.settings === 'object' ? c.settings : undefined);
  const defaults = Object.values(live.collections ?? {}).some((c) => settingsOf(c)?.defaultAuthorId !== undefined);
  const directory = projectAuthors(live);
  const credited = creditedAuthorIds(live);
  const uncredited = Object.keys(directory).some((id) => !credited.has(id));
  if (!defaults && !uncredited) return live;
  const collections = !defaults
    ? live.collections
    : Object.fromEntries(
        Object.entries(live.collections).map(([id, c]) => {
          const settings = settingsOf(c);
          if (settings?.defaultAuthorId === undefined) return [id, c];
          const { defaultAuthorId: _defaultAuthorId, ...rest } = settings;
          void _defaultAuthorId;
          return [id, { ...c, settings: rest }];
        })
      );
  const { authors: was, ...rest } = live;
  const authors = Object.fromEntries(Object.entries(directory).filter(([id]) => credited.has(id)));
  return { ...rest, collections, ...(was && Object.keys(authors).length ? { authors: { ...was, authors } } : {}) };
}

/** The site's published pages and entries, with the old addresses as the website keeps them (see publishedState). */
function publishedContent(state: ProjectState): ProjectState {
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
    const temporary = r.temporary ? { temporary: true as const } : {};
    if (!r.query && !r.hash && r.page) return [{ from: r.from, pageId: r.page.id, ...temporary }];
    if (!r.query && !r.hash && r.entry) return [{ from: r.from, entryId: r.entry.entry.id, ...temporary }];
    return [
      {
        from: r.from,
        to: r.to + r.query + r.hash,
        ...temporary,
        ...(r.rule.archiveOf !== undefined ? { archiveOf: r.rule.archiveOf } : {})
      }
    ];
  });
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
