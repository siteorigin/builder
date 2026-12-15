/**
 * How the addresses a WordPress import found (#5770, shared/wordpress-migration) fare on the website as the project
 * has it now (#5783): each served at the same address, sent on by a redirect, or lost. Worked out afresh from
 * the project, never from what the import noted of each (`status`, `to`), so an entry published, an address changed or
 * a redirect added since counts at once. Every address is followed as Test an address follows it (./redirect-trace), so
 * the two agree: one spelled with other capital letters is another address. A site kept back (Coming
 * soon or Maintenance) is read as it will be once it is public, since that is when its old addresses come to it.
 */
import type { ProjectState } from '@shared/types';
import type { MigrationUrlKind, WordpressMigrationUrl } from '@shared/wordpress-migration';
import { entryRoute, findEntry, isDraftEntry, isScheduledEntry } from '@shared/collections';
import { isExternalRedirect, splitRedirectTarget, type TraceEnd } from '@shared/redirects';
import { siteMount } from '@shared/public-url';
import { holdingMode } from '@shared/site-visibility';
import { isFileAddress, readablePath } from '@shared/routes';
import { RSS_HREF, siteFeedGap } from '@shared/rss-files';
import { createRedirectTracer } from './redirect-trace';

export const PARITY_OUTCOMES = ['unmapped', 'redirected', 'matched'] as const;
export type ParityOutcome = (typeof PARITY_OUTCOMES)[number];

/**
 * Why an address is unmapped: it is outside the folder the website is published in (`outside`), it is told apart by its
 * query, which the website's addresses never are (`query`), a draft or a scheduled entry is there or at the end of its
 * redirect (`draft`, `scheduled`), its redirect leads to an address the website has nothing at (`missing`), waits for an
 * archive (`pending`), waits for the site's feed, which wants a Public URL (`feed-url`) and then a published entry it
 * lists (`feed-entries`; siteFeedGap), goes round in a loop (`loop`) or names no address the site can have (`invalid`),
 * the website's own differs from it in capital letters, which many hosts tell apart (`case`), or nothing is there
 * (`none`).
 */
export type UnmappedReason =
  'outside' | 'query' | 'draft' | 'scheduled' | 'missing' | 'pending' | 'feed-url' | 'feed-entries' | 'loop' | 'invalid' | 'case' | 'none';

/** One of the old site's addresses, and how it fares. */
export interface ParityRow {
  /** The address, as the import found it, from its host's root: unique among the rows. */
  from: string;
  kind: MigrationUrlKind;
  outcome: ParityOutcome;
  /** The import's own row for it, the latest one's: where it was to lead, for what puts an unmapped one right. */
  url: WordpressMigrationUrl;
  /**
   * Where visitors land: the website's address, its folder included, or another site's. For an unmapped one, where its
   * draft is or its redirect leads, when there is such a place.
   */
  to?: string;
  /** The page's, entry's or archive's title there. */
  title?: string;
  /** A redirect's status: 302 when any step of the way is temporary. */
  status?: 301 | 302;
  /** A chain's first old address on the way, the website's folder included, and how many it passes through in all. */
  via?: { first: string; hops: number };
  /** Why it is unmapped. */
  reason?: UnmappedReason;
  /**
   * For a working address the import found for one page or post (#6100), when visitors now get something else there: the
   * item the import brought (`item`: a page, or a post, an entry), its title, where it is now (`at`, the website's folder
   * included) and whether the website leaves it out (`draft`, or `scheduled` for a post whose time is still ahead), or
   * `gone` when the project no longer has it, named by the title the import recorded for it when there is one. A deliberate replacement is the author's to
   * make, so the address still counts as working.
   */
  expected?: ExpectedItem;
}

/** The page or post an old address was imported for, as the project has it now (ParityRow.expected). */
export type ExpectedItem = { item: 'page' | 'post' } & (
  { gone: true; title?: string } | { gone?: undefined; title: string; at?: string; draft?: true; scheduled?: true }
);

export interface MigrationParity {
  /** How many imports found them. */
  imports: number;
  /** Each address once, in the order the imports found them. */
  rows: ParityRow[];
  counts: Record<ParityOutcome, number>;
  /** How many working addresses now answer with another item than the page or post they were imported for (ParityRow.expected). */
  replaced: number;
  /**
   * How many items the imports brought with an old address no one confirmed (#6154): it is not among the rows, since
   * the import never knew it, so none of the rows' counts can say it works. Its latest import says.
   */
  unverified: number;
}

/** Whether the project has a migration scorecard to show: a WordPress import went into it, and it is not dismissed. */
export const hasMigrationScorecard = (state: Pick<ProjectState, 'wordpressMigration'> | null | undefined): boolean =>
  !!state?.wordpressMigration && !state.wordpressMigration.dismissed;

/** How every address the project's WordPress imports found fares now, or null with no scorecard to show. */
export function migrationParity(state: ProjectState): MigrationParity | null {
  if (!hasMigrationScorecard(state)) return null;
  const { batches } = state.wordpressMigration!;
  // An address several imports found, or one import found twice (as a page and as an archive), is one address here.
  const urls = new Map<string, WordpressMigrationUrl>();
  for (const batch of batches) {
    const own = new Set<string>();
    for (const url of batch.urls) {
      if (own.has(url.from)) continue;
      own.add(url.from);
      urls.set(url.from, url);
    }
  }
  const trace = createRedirectTracer(holdingMode(state.site) ? { ...state, site: { ...state.site, visibility: undefined } } : state);
  const mount = siteMount(state.site);
  // What the feed waits for reads every entry, so it is worked out once, and only when a redirect waits for it.
  let gap: ReturnType<typeof siteFeedGap> | undefined;
  const feedGap = () => (gap ??= siteFeedGap(state));
  const counts: Record<ParityOutcome, number> = { unmapped: 0, redirected: 0, matched: 0 };
  let replaced = 0;
  const rows = [...urls.values()].map((url): ParityRow => {
    const row = { from: url.from, kind: url.kind, url, ...fate(state, trace, mount, url, feedGap) };
    counts[row.outcome]++;
    if (row.expected) replaced++;
    return row;
  });
  // An item imported again since with its address known is no longer unverified.
  const unverified = new Set<string>();
  for (const batch of batches)
    for (const item of batch.items) {
      const at = JSON.stringify(item.target);
      if (item.unverifiedAddress) unverified.add(at);
      else unverified.delete(at);
    }
  return { imports: batches.length, rows, counts, replaced, unverified: unverified.size };
}

type Fate = Omit<ParityRow, 'from' | 'kind' | 'url'>;

function fate(
  state: ProjectState,
  trace: ReturnType<typeof createRedirectTracer>,
  mount: string,
  url: WordpressMigrationUrl,
  feedGap: () => ReturnType<typeof siteFeedGap>
): Fate {
  const lost = (reason: UnmappedReason, at: { to?: string; title?: string } = {}): Fate => ({ outcome: 'unmapped', reason, ...at });
  const asks = oldSiteAddress(mount, url.from);
  if (!asks) return lost('outside');
  const { at, query } = asks;
  let t = trace(at + query);
  // What the website has in other capitals tells why: that one may arrive nowhere either, and else only they differ.
  if (t?.end.kind === 'none' && t.end.otherwise !== undefined) t = trace(t.end.otherwise + query);
  if (!t) return lost('none');
  const { end, hops } = t;
  // What a query names (`/?p=42`) is not what the website has at the path: only a redirect there sends it anywhere.
  if (query && !hops.length) return lost('query');
  const place = 'to' in end ? { to: isExternalRedirect(end.to) ? end.to : mount + end.to } : {};
  const named = 'title' in end ? { ...place, title: end.title } : place;
  if (end.kind === 'none' || end.kind === 'loop' || end.kind === 'invalid' || end.kind === 'missing') return lost(end.kind, place);
  if (end.kind === 'outside') return lost('outside');
  // Where the way starts, as the website spells it: publishing what is there, or what it
  // waits for, leaves another spelling as lost as it was.
  const asked = readablePath(at);
  const spelled = hops.length ? hops[0].from : end.to;
  if (slashed(spelled) !== slashed(asked)) return lost('case', { to: mount + spelled });
  if (end.kind === 'pending') {
    // The feed waits for its own two things, not for a post: say which is missing.
    if (splitRedirectTarget(end.to).path !== RSS_HREF) return lost('pending', place);
    return lost(feedGap() === 'public-url' ? 'feed-url' : 'feed-entries', place);
  }
  if ((end.kind === 'page' || end.kind === 'entry') && end.draft)
    return lost(end.kind === 'entry' && isScheduledEntry(end.entry.entry) ? 'scheduled' : 'draft', named);
  const other = expectedElsewhere(state, mount, url, end);
  const expected = other ? { expected: other } : {};
  if (!hops.length) return { outcome: 'matched', ...named, ...expected };
  return {
    outcome: 'redirected',
    ...named,
    ...expected,
    to: t.landing ?? named.to,
    status: t.temporary ? 302 : 301,
    ...(hops.length > 1 ? { via: { first: mount + hops[1].from, hops: hops.length - 1 } } : {})
  };
}

/**
 * The page or post an address was imported for, when what visitors get at the end of it (`end`) is something else:
 * another page or entry, an archive, the feed, a file or another site. Undefined when it is that item, or the import
 * named no single item for it (an archive's address, or one whose target it never knew).
 */
function expectedElsewhere(state: ProjectState, mount: string, url: WordpressMigrationUrl, end: TraceEnd): ExpectedItem | undefined {
  const { target } = url;
  if (target?.kind === 'page' && end.kind === 'page' && end.page.id === target.pageId) return undefined;
  if (target?.kind === 'entry' && end.kind === 'entry' && end.entry.entry.id === target.entryId) return undefined;
  return importedItem(state, mount, url);
}

/** The page or post an address was imported for, as the project has it now, or undefined when the import named no single item for it. */
export function importedItem(state: ProjectState, mount: string, { target, title }: WordpressMigrationUrl): ExpectedItem | undefined {
  const gone = (item: 'page' | 'post'): ExpectedItem => ({ item, gone: true, ...(title?.trim() ? { title } : {}) });
  if (target?.kind === 'page') {
    const page = Object.hasOwn(state.pages, target.pageId) ? state.pages[target.pageId] : undefined;
    if (!page) return gone('page');
    // As the website has it: the home page is never left out.
    const draft = page.draft === true && page.id !== state.site.homePageId;
    return { item: 'page', title: page.title, at: mount + page.route, ...(draft ? { draft: true as const } : {}) };
  }
  if (target?.kind === 'entry') {
    const found = findEntry(state, target.entryId);
    if (!found) return gone('post');
    const route = entryRoute(found.collection, found.entry);
    const left = isDraftEntry(found.entry);
    return {
      item: 'post',
      title: found.entry.title,
      ...(route !== undefined ? { at: mount + route } : {}),
      ...(left ? (isScheduledEntry(found.entry) ? { scheduled: true as const } : { draft: true as const }) : {})
    };
  }
  return undefined;
}

/** An address without its final slash, which the website answers with and without. */
const slashed = (path: string) => path.replace(/\/$/, '');

/**
 * An old site's address (`/blog/old/?p=2`, from its host's root) as the website is asked for it: its path with the folder
 * the website is published in taken off, and its query or section apart. Null for one outside that folder.
 */
export function oldSiteAddress(mount: string, from: string): { at: string; query: string } | null {
  const cut = from.search(/[?#]/);
  const within = withinMount(mount, cut < 0 ? from : from.slice(0, cut));
  if (within === null) return null;
  // An import gives every address a final slash, a file's (`/offer.html`, of a permalink ending in one) among them.
  const file = within.replace(/\/$/, '');
  return { at: isFileAddress(file) ? file : within, query: cut < 0 ? '' : from.slice(cut) };
}

/** An address from its host's root as the website has it, the folder it is published in taken off, or null outside that folder. */
function withinMount(mount: string, path: string): string | null {
  if (path === mount) return '/';
  return path.startsWith(`${mount}/`) ? path.slice(mount.length) : null;
}
