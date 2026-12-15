/**
 * What the old site's Redirection rules (#6157, wordpress-redirections.ts) become on this website: each simple one a
 * redirect from its old address to what the import brought of where it led, offered for the author to confirm, and each
 * other listed with why it is theirs to look at. Worked out from the project as the import leaves it, as the menus are
 * (checkPlan's `after`), so an address a page, a post, an archive, a file or another redirect has there is never
 * offered, and adding the ones offered is never why an import is refused.
 */
import type { ProjectState } from '@shared/types';
import type { PostImportRedirection } from '@shared/api';
import type { MigrationUrlTarget, WordpressMigrationUrl } from '@shared/wordpress-migration';
import { validateOperation, type Op } from '@shared/ops';
import { addressKey } from '@shared/routes';
import { createTracer, type RedirectTrace } from '@shared/redirects';
import { collectionRouteOwner, entryRoute, findEntry, isDraftEntry } from '@shared/collections';
import { isDraftPage } from '@engine/published-state';
import { redirectAdd } from '@engine/apply-redirects';
import { MAX_IMPORT_REDIRECTS, homeOf, keptAddress, oldUrlsOf, outside, type PostImportPlan } from './plan';
import { shownAddress, type SourceRedirection } from './wordpress-redirections';

/** A rule as the review shows it, with the redirect confirming it adds, when it can be kept. */
export interface RedirectionOffer {
  preview: PostImportRedirection;
  op?: Op<'redirect.add'>;
  /** Its row in the migration record (#5770), as left unconfirmed: none for a rule that answers no single address. */
  row?: WordpressMigrationUrl;
}

/** What a rule leads to here: a page, an entry or an archive page, by the address it has. */
type Destination = { pageId: string } | { entryId: string } | { to: string };

/** The plan's posts and pages by the old address each had, null for an address two of them had. */
export type OldAddresses = ReadonlyMap<string, { pageId: string } | { entryId: string } | null>;

/** Read of the plan as reviewed, the posts and pages already here among it, before anything spends it. */
export function oldAddressesOf(plan: Pick<PostImportPlan, 'posts' | 'pages'>): OldAddresses {
  const out = new Map<string, { pageId: string } | { entryId: string } | null>();
  const add = (path: string | undefined, item: { pageId: string } | { entryId: string }) => {
    if (path) out.set(addressKey(path), out.has(addressKey(path)) ? null : item);
  };
  for (const p of plan.pages) add(p.oldPath, { pageId: p.pageId });
  for (const p of plan.posts) add(p.oldPath, { entryId: p.entryId });
  return out;
}

const same = (a: Destination, b: Destination) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The rules of `plan`, as reviewed, for the project `after` the import leaves from `before`. `old` are the addresses
 * its posts and pages had (oldAddressesOf), and `leaving` the starter's sample pages the import offers to take away (#6130).
 */
export function redirectionOffers(
  before: ProjectState,
  after: ProjectState,
  plan: Pick<PostImportPlan, 'source' | 'mount' | 'redirections'>,
  old: OldAddresses,
  leaving: readonly string[] = []
): RedirectionOffer[] {
  const rules = plan.redirections ?? [];
  if (!rules.length) return [];
  const { mount } = plan;
  const { oldUrl } = oldUrlsOf(plan);
  const home = (plan.source.siteKey && homeOf(plan.source.siteKey)) || '';
  const trace = createTracer(after);
  const brought = new Set([...old.values()].flatMap((x) => (!x ? [] : 'pageId' in x ? [x.pageId] : [x.entryId])));
  /** The collections it brought posts to: no other's archives stand for the old site's. */
  const blogs = Object.values(after.collections)
    .filter((c) => Object.keys(c.entries).some((id) => brought.has(id)))
    .map((c) => c.settings.id);
  const count = (s: ProjectState) => s.site.redirects?.length ?? 0;
  let room = MAX_IMPORT_REDIRECTS - Math.max(0, count(after) - count(before));
  // Each rule sees those before it added, and nothing else of the project is ever changed.
  const working: ProjectState = { ...after, site: { ...after.site, redirects: [...(after.site.redirects ?? [])] } };

  /** Where `d` is now, its title, and whether it is a draft the website leaves out. */
  const placeOf = (d: Destination): { to: string; title?: string; pending?: true } | null => {
    if ('to' in d) return d;
    if ('pageId' in d) {
      const page = Object.hasOwn(after.pages, d.pageId) ? after.pages[d.pageId] : undefined;
      return page ? { to: page.route, title: page.title, ...(isDraftPage(after, page) ? { pending: true } : {}) } : null;
    }
    const found = findEntry(after, d.entryId);
    const route = found && entryRoute(found.collection, found.entry);
    return route ? { to: route, title: found.entry.title, ...(isDraftEntry(found.entry) ? { pending: true } : {}) } : null;
  };
  /** The page, entry or archive page at the end of the way `t`, whatever way it took. */
  const endOf = ({ end }: RedirectTrace): Destination | null =>
    end.kind === 'page'
      ? { pageId: end.page.id }
      : end.kind === 'entry'
        ? { entryId: end.entry.entry.id }
        : end.kind === 'archive' || end.kind === 'pending'
          ? { to: end.to }
          : null;
  /** What the old site had at `path`, as the import brought it: never a page only this project has there. */
  const destinationAt = (path: string): Destination | { reason: string } => {
    if (addressKey(path) === addressKey(`${home}/`)) return { pageId: after.site.homePageId };
    const item = old.get(addressKey(path));
    if (item) return item;
    if (item === null) return { reason: `It leads to ${shownAddress(path)}, the old address of more than one post or page.` };
    const at = keptAddress(mount, path);
    const t = at === null ? null : trace(at);
    const end = t && endOf(t);
    const ours = (to: string) => {
      const owner = collectionRouteOwner(after, to);
      return owner?.kind === 'collection' && blogs.includes(owner.collectionId);
    };
    if (end && ('to' in end ? ours(end.to) : brought.has('pageId' in end ? end.pageId : end.entryId))) return end;
    return { reason: `It leads to ${shownAddress(path)}, which is not a page or post of this import.` };
  };

  const decide = (r: SourceRedirection): Omit<RedirectionOffer, 'row'> & { target?: Destination; kept?: true } => {
    const shown = { id: r.id, from: r.from, ...(r.target ? { target: r.target } : {}) };
    const cannot = (reason: string, target?: Destination) => ({ preview: { ...shown, reason }, ...(target ? { target } : {}) });
    if (r.reason || !r.path || !r.end) return cannot(r.reason ?? 'It answers no single address.');
    const target = destinationAt(r.end);
    if ('reason' in target) return cannot(target.reason);
    const place = placeOf(target);
    if (!place) return cannot(`It leads to ${shownAddress(r.end)}, which has no page on this website.`);
    const preview: PostImportRedirection = { ...shown, ...place, ...(r.temporary ? { temporary: true } : {}) };
    const from = keptAddress(mount, r.path);
    if (from === null) return cannot(`This address can’t be kept, because ${outside(mount)}.`, target);
    // What the website answers there once the import is in.
    const now = trace(from);
    const there = now && endOf(now);
    if (there && same(there, target)) return { preview: { ...preview, kept: true }, target, kept: true };
    if (now?.hops.length) return cannot(`${now.hops[0].from} already sends visitors to ${now.hops[0].to}.`, target);
    if (now?.end.kind === 'page' && leaving.includes(now.end.page.id))
      return cannot(`The sample page “${now.end.title}” has this address until it is removed.`, target);
    if (now && (now.end.kind === 'page' || now.end.kind === 'entry'))
      return cannot(`The ${now.end.kind === 'page' ? 'page' : 'post'} “${now.end.title}” has this address.`, target);
    if (room <= 0) return cannot(`An import keeps at most ${MAX_IMPORT_REDIRECTS.toLocaleString()} old addresses working.`, target);
    const op: Op<'redirect.add'> = {
      type: 'redirect.add',
      from,
      ...target,
      ...(r.temporary ? { temporary: true } : {}),
      ...oldUrl(from, r.path)
    };
    // As the import's batch checks it, then as the engine adds it: whatever either refuses is said in its words.
    const valid = validateOperation(op);
    if (!valid.ok) return cannot('Its address is not one the website can keep.', target);
    const was = working.site.redirects;
    try {
      redirectAdd(working, op);
    } catch (e) {
      working.site.redirects = was;
      return cannot((e as Error).message, target);
    }
    room--;
    return { preview, op, target };
  };

  /** A destination as the migration record names it. */
  const recorded = (d: Destination | undefined): MigrationUrlTarget | undefined => {
    if (!d || 'to' in d) return undefined;
    if ('pageId' in d) return { kind: 'page', pageId: d.pageId };
    const found = findEntry(after, d.entryId);
    return found && { kind: 'entry', collectionId: found.collection.settings.id, entryId: d.entryId };
  };
  return rules.map((r): RedirectionOffer => {
    const { preview, op, target, kept } = decide(r);
    if (!r.path) return { preview, ...(op ? { op } : {}) };
    const at = recorded(target);
    const named = {
      kind: 'redirection' as const,
      from: r.from,
      ...(at ? { target: at } : {}),
      ...(preview.title ? { title: preview.title } : {})
    };
    const row: WordpressMigrationUrl = kept
      ? { ...named, status: 'existing', to: preview.to!, ...(preview.pending ? { pending: true } : {}) }
      : { ...named, status: 'unmapped', reason: preview.reason ?? 'It was left out of the import.' };
    return { preview, ...(op ? { op } : {}), row };
  });
}

/** The migration record's rows of `offers`, those `confirmed` (by ID) sent on by the import. */
export function redirectionRows(offers: readonly RedirectionOffer[], confirmed: ReadonlySet<string>): WordpressMigrationUrl[] {
  return offers.flatMap(({ preview, op, row }) => {
    if (!row) return [];
    if (!op || !confirmed.has(preview.id)) return [row];
    const { reason: _reason, ...rest } = row;
    return [{ ...rest, status: 'redirect' as const, to: preview.to!, ...(preview.pending ? { pending: true as const } : {}) }];
  });
}
