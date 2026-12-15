/**
 * The redirects the WordPress migration scorecard can add by itself (#5795): one for each unmapped address the imports
 * found for exactly one page or post that is on the website now, at another address. Nothing is guessed: an address two
 * items had, one whose item is gone or not published, and one the site can't keep a redirect at, or that would make a
 * chain, is the author's to settle in Redirects (migrationRedirectWay). Each is an ordinary redirect.add, to the item
 * itself, so it follows the item when it moves and never goes round a loop.
 *
 * Worked out with each change to the project, for thousands of addresses, so what redirect.add refuses (redirectAdd) is
 * looked up here in lists made once, rather than by trying each one; redirect.add still has the last word.
 */
import type { ProjectState, SiteRedirect } from '@shared/types';
import type { Op } from '@shared/ops';
import type { WordpressMigrationUrl } from '@shared/wordpress-migration';
import { archiveRouteOwner, collectionRoutes, isDraftEntry, siteEntries } from '@shared/collections';
import {
  isExternalRedirect,
  isParkedRedirect,
  libraryFileAt,
  oldUrlPath,
  redirectRecords,
  redirectSourceProblem,
  redirectTargetKey
} from '@shared/redirects';
import { addressKey, normalizeOldAddress } from '@shared/routes';
import { siteMount } from '@shared/public-url';
import { migrationParity, oldSiteAddress, type MigrationParity, type ParityRow } from './migration-parity';
import { isDraftPage } from '@engine/published-state';

/**
 * Why an address whose item is on the website is still not offered a redirect: more than one imported item had it
 * (`contested`), or a redirect the site keeps already leads to it (`led-to`), which would go on through the new one.
 */
export type MigrationRedirectHeld = 'contested' | 'led-to';

export interface MigrationRedirects {
  /** The redirect each address can be given, by the address as the scorecard's row names it (ParityRow.from). */
  ops: Map<string, Op<'redirect.add'>>;
  held: Map<string, MigrationRedirectHeld>;
}

/** An old address as the website would keep a redirect for it, or null where it can't have one: outside its folder, or told apart by a query. */
function keptAs(mount: string, from: string, queried = false): { at: string; key: string } | null {
  const asks = oldSiteAddress(mount, from);
  return asks && (queried || !asks.query) ? { at: asks.at, key: addressKey(normalizeOldAddress(asks.at)) } : null;
}

/** Whether the site could keep a redirect at an old address, whatever it has there now. */
const canBeOld = (at: string): boolean => !/^\/\/|\\|%2f|%5c/i.test(at) && !redirectSourceProblem(normalizeOldAddress(at));

/** The keys of the addresses something of the site's has already, a draft or another redirect included: none can be an old address. */
function takenAddresses(state: ProjectState): Set<string> {
  return new Set([
    ...Object.values(state.pages).map((p) => addressKey(p.route)),
    ...collectionRoutes(state).map((o) => addressKey(o.route)),
    ...redirectRecords(state).map((r) => addressKey(r.from))
  ]);
}

/**
 * The addresses more than one thing had on the old site, by key: every spelling the website can't tell apart is one
 * address, and so is one with a query, which a redirect at its path sends on too. An item an earlier import brought that the project no longer has gives way to what a later one brought.
 */
function contestedAddresses(state: ProjectState, mount: string): Set<string> {
  const batches = state.wordpressMigration?.batches ?? [];
  const entries = new Set(Object.values(state.collections ?? {}).flatMap((c) => Object.keys(c.entries)));
  const gone = ({ target }: WordpressMigrationUrl) =>
    (target?.kind === 'page' && !Object.hasOwn(state.pages, target.pageId)) || (target?.kind === 'entry' && !entries.has(target.entryId));
  const named = batches.map((b) =>
    b.urls.flatMap((url) => {
      const kept = keptAs(mount, url.from, true);
      return kept ? [{ url, key: kept.key }] : [];
    })
  );
  const latest = new Map<string, number>();
  // Told apart by its query too: only what a later import found for the same address takes its place.
  const whole = (url: WordpressMigrationUrl, key: string) => key + (oldSiteAddress(mount, url.from)?.query ?? '');
  named.forEach((urls, i) => urls.forEach(({ url, key }) => latest.set(whole(url, key), i)));
  const claims = new Map<string, string>();
  const contested = new Set<string>();
  named.forEach((urls, i) => {
    for (const { url, key } of urls) {
      if (!url.contested && i < latest.get(whole(url, key))! && gone(url)) continue;
      const { target } = url;
      // An entry is the same one whichever collection it was in then.
      const claim = target?.kind === 'entry' ? `entry ${target.entryId}` : JSON.stringify(target ?? null);
      if (url.contested || (claims.has(key) && claims.get(key) !== claim)) contested.add(key);
      claims.set(key, claim);
    }
  });
  return contested;
}

/** The redirects the scorecard can add to `state`, whose `parity` it shows. */
export function migrationRedirects(state: ProjectState, parity: MigrationParity): MigrationRedirects {
  const ops: MigrationRedirects['ops'] = new Map();
  const held: MigrationRedirects['held'] = new Map();
  // Anything else unmapped has something of the site's at its address, or one the website can't answer.
  const lost = parity.rows.filter((r) => r.reason === 'none' && (r.url.target?.kind === 'page' || r.url.target?.kind === 'entry'));
  if (!lost.length) return { ops, held };
  const mount = siteMount(state.site);
  const live = new Set(siteEntries(state).flatMap((e) => (isDraftEntry(e.entry) ? [] : [e.entry.id])));
  const taken = takenAddresses(state);
  const contested = contestedAddresses(state, mount);
  const ledTo = new Set(
    redirectRecords(state).flatMap((r) =>
      r.to !== undefined && !isExternalRedirect(r.to) && !isParkedRedirect(r) ? [redirectTargetKey(r.to)] : []
    )
  );
  const tried: Array<{ row: ParityRow; op: Op<'redirect.add'> }> = [];
  for (const row of lost) {
    const { target } = row.url;
    const kept = keptAs(mount, row.from);
    if (!kept || !target) continue;
    const to =
      target.kind === 'page' && Object.hasOwn(state.pages, target.pageId) && !isDraftPage(state, state.pages[target.pageId])
        ? { pageId: target.pageId }
        : target.kind === 'entry' && live.has(target.entryId)
          ? { entryId: target.entryId }
          : null;
    if (!to) continue;
    if (contested.has(kept.key)) held.set(row.from, 'contested');
    else if (ledTo.has(kept.key)) held.set(row.from, 'led-to');
    else if (
      canBeOld(kept.at) &&
      !taken.has(kept.key) &&
      !archiveRouteOwner(state, normalizeOldAddress(kept.at)) &&
      !libraryFileAt(state, kept.at)
    ) {
      // Two spellings the website can't tell apart are one address: the first has it.
      taken.add(kept.key);
      tried.push({ row, op: { type: 'redirect.add', from: kept.at, ...to } });
    }
  }
  if (!tried.length) return { ops, held };
  // As the scorecard will read them once they are there: only one that lands on its own item, at once and for good.
  const added = tried.map(
    ({ op: { type: _type, from, ...to } }) => ({ from: normalizeOldAddress(from), custom: true, ...to }) as SiteRedirect
  );
  const after = migrationParity({
    ...state,
    site: { ...state.site, redirects: [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...added] },
    wordpressMigration: {
      schemaVersion: state.wordpressMigration!.schemaVersion,
      batches: [{ ...state.wordpressMigration!.batches[0], items: [], urls: tried.map((t) => t.row.url) }]
    }
  });
  const arrives = new Set(
    after?.rows.flatMap((r) => (r.outcome === 'redirected' && r.status === 301 && !r.via && !r.expected ? [r.from] : []))
  );
  for (const { row, op } of tried) if (arrives.has(row.from)) ops.set(row.from, op);
  return { ops, held };
}

/**
 * Where in Redirects an unmapped address is settled by hand: at the redirect the site keeps for it (`kept`, by its old
 * address), or as a new one from it (`add`), with nothing chosen of where it goes. Neither for one the site can't keep a
 * redirect at: a page or draft is there, it is outside the website's folder, or only its query tells it apart.
 */
export function migrationRedirectWay(state: ProjectState, from: string): { kept?: string; add?: string } {
  const address = keptAs(siteMount(state.site), from);
  const records = redirectRecords(state);
  const kept = records.find(
    (r) => (address && addressKey(r.from) === address.key) || (r.oldUrl !== undefined && oldUrlPath(r.oldUrl) === from)
  );
  if (kept) return { kept: kept.from };
  if (!address || !canBeOld(address.at) || takenAddresses(state).has(address.key)) return {};
  return { add: address.at };
}
