/**
 * The batch a committed WordPress import records in the project's migration record (#5770, shared/wordpress-migration):
 * built from the plan the import committed, the plan as the review made it (for the posts and pages already here that
 * importing left as they were), the library IDs its pictures were given, and the files the library refused, against the
 * project as it was before the import. Pure: the caller gives the batch its ID and time.
 */
import type { ProjectState } from '@shared/types';
import { isImageBlock } from '@shared/richtext';
import { RSS_HREF } from '@shared/rss-files';
import { addressesLeft } from '@shared/published';
import { documentAddress, redirectDocument } from '@shared/redirects';
import { addressKey } from '@shared/routes';
import {
  MAX_MIGRATION_ITEMS,
  MAX_MIGRATION_MISSING,
  MAX_MIGRATION_REASON,
  MAX_MIGRATION_TITLE,
  MAX_MIGRATION_SHORTCODES,
  MAX_MIGRATION_URLS,
  WORDPRESS_MIGRATION_BATCH,
  WORDPRESS_MIGRATION_ITEM,
  WORDPRESS_MIGRATION_URL,
  WORDPRESS_SEO_FIELDS,
  latestMigrationItems,
  migrationItemId,
  type MigrationItemTarget,
  type MigrationMediaReason,
  type WordpressMigrationBatch,
  type WordpressMigrationItem,
  type WordpressMigrationUrl
} from '@shared/wordpress-migration';
import {
  fileLinks,
  onWebsite,
  outside,
  pageFileLinks,
  widgetPictures,
  type PlannedPage,
  type PlannedPost,
  type PostImportPlan
} from './plan';

export interface MigrationBatchInput {
  id: string;
  importedAt: string;
  /** The plan the import committed (selectPlan's). */
  plan: PostImportPlan;
  /** The plan as the review made it, the posts and pages already here that the import leaves as they are among it. */
  reviewed: PostImportPlan;
  /** Each picture's and file's library ID, by media key, for those that came. */
  assetIds: ReadonlyMap<string, string>;
  /** The media keys of each file the library refused as the import added it. */
  refused: Iterable<ReadonlySet<string>>;
  /** The project as it was before the import. */
  before: ProjectState;
  /** The old site's Redirection rules (#6157), each as the import decided it (redirectionRows). */
  redirections?: readonly WordpressMigrationUrl[];
}

/** Why a query address can't be kept: the website's addresses have none. */
const QUERY_REASON = 'an address with a query can’t be an address of the website';
/** Why the address a post or page already here has at the source now is not kept, when importing left it as it was. */
const SKIPPED_REASON = 'the post or page already here was left as it is, so its address at the source now is not kept';
/** Why the old front page's address is not this page's: it is the website's own, which shows the Home page. */
const FRONT_REASON = 'it was the old website’s front page, whose address stays with the Home page';

/** The batch, or null for an import that names no WordPress post, page or address. */
export function migrationBatch(input: MigrationBatchInput): WordpressMigrationBatch | null {
  const { plan, reviewed } = input;
  if (plan.source.kind !== 'wordpress') return null;
  const collectionId = plan.collection.id;
  // Addresses as the import plan and the engine compare them (#6120).
  const lower = addressKey;
  const items: WordpressMigrationItem[] = [];
  const urls: WordpressMigrationUrl[] = [];
  const seen = new Map<string, WordpressMigrationUrl>();
  const url = (row: WordpressMigrationUrl) => {
    // Each spelling the old site had is a row of its own, capitals and accents included: an exact-match host answers
    // each apart (#6120).
    const k = `${row.kind}\n${row.from}`;
    const first = seen.get(k);
    if (first) {
      // Two items had it: the row kept says so, since the other leaves no row of its own (#5795).
      if (JSON.stringify(first.target) !== JSON.stringify(row.target)) first.contested = true;
      return;
    }
    seen.set(k, row);
    // A reason the review gives in full (one naming a long address) is clipped: the record is never why an import fails.
    if (row.reason && row.reason.length > MAX_MIGRATION_REASON) row.reason = `${row.reason.slice(0, MAX_MIGRATION_REASON - 1)}…`;
    urls.push(row);
  };
  // The redirects the project had, and the page addresses an export delivered, by their address in lowercase.
  const redirects = new Map(
    (input.before.site.redirects ?? []).flatMap((r) => (typeof r?.from === 'string' ? [[lower(r.from), r] as const] : []))
  );
  // The addresses an export delivered for a page that it has left since, which the website keeps working for it.
  const left = new Set(addressesLeft(input.before).flatMap((r) => ('pageId' in r && r.pageId ? [`${r.from}\n${r.pageId}`] : [])));
  const mediaByKey = new Map(plan.media.map((m) => [m.key, m]));
  const refused = [...input.refused];
  // What the project's earlier imports of these items could not bring.
  const earlier = latestMigrationItems(input.before.wordpressMigration);

  /** An item's title as it came, clipped as a reason is: what names it once the project no longer has it (#6100). */
  const titled = (p: PlannedPost | PlannedPage): { title?: string } => {
    const title = (p.title ?? '').trim();
    return title ? { title: title.length > MAX_MIGRATION_TITLE ? `${title.slice(0, MAX_MIGRATION_TITLE - 1)}…` : title } : {};
  };

  /** An item's own old address: where it is now, sent on to it, kept by the project already, or lost. */
  const itemUrl = (
    kind: 'post' | 'page',
    p: PlannedPost | PlannedPage,
    target: MigrationItemTarget,
    pending: (at: string) => boolean,
    skipped: boolean
  ) => {
    const from = p.oldPath ?? p.migration?.queryAddress;
    if (!from) return;
    const named = titled(p);
    const keep = (row: WordpressMigrationUrl) => url({ ...row, ...named });
    const lost = (reason?: string) => keep({ kind, from, status: 'unmapped', target, ...(reason ? { reason } : {}) });
    if (!p.oldPath) return lost(QUERY_REASON);
    if (p.lostAddress) return lost(p.lostReason);
    if (p.redirectFrom) {
      if (skipped) return lost(SKIPPED_REASON);
      return keep({ kind, from, status: 'redirect', target, to: p.route, ...(pending(p.redirectFrom) ? { pending: true } : {}) });
    }
    const at = onWebsite(plan.mount, p.oldPath);
    if (at === null) return lost(outside(plan.mount));
    if (lower(at) === lower(p.route))
      return keep({ kind, from, status: 'matched', target, to: p.route, ...(pending(at) ? { pending: true } : {}) });
    const was = redirects.get(lower(at));
    if (was) {
      const file = typeof was.assetId === 'string' ? documentAddress(redirectDocument(input.before, was.assetId)) : null;
      return keep({
        kind,
        from,
        status: 'existing',
        target,
        to: file !== null ? file + (was.suffix ?? '') : typeof was.to === 'string' ? was.to : p.route
      });
    }
    if (kind === 'page' && 'pageId' in p && left.has(`${lower(at)}\n${p.pageId}`))
      return keep({ kind, from, status: 'existing', target, to: p.route });
    // WordPress's static front page, imported as a page of its own: its address stays with the Home page.
    if (at === '/') return lost(FRONT_REASON);
    // Let go of by the author, or by nothing the import could tell.
    return lost();
  };

  // A post in its language's collection (#6313) is that one's.
  const postTarget = (p: PlannedPost): MigrationItemTarget => ({
    kind: 'entry',
    collectionId: p.collectionId ?? collectionId,
    entryId: p.entryId
  });
  const pageTarget = (p: PlannedPage): MigrationItemTarget => ({ kind: 'page', pageId: p.pageId });
  const postPending = (at: string) => !!plan.postAddresses[lower(at)]?.pending;

  for (const p of plan.posts) {
    const target = postTarget(p);
    itemUrl('post', p, target, postPending, false);
    // The numbered pages its Page Breaks split it into on the old site (#6222), each sent on to it as its own address is.
    for (const at of p.addressRedirects ?? [])
      url({
        kind: 'post',
        from: `${plan.mount}${at}`,
        status: 'redirect',
        target,
        to: p.route,
        ...(postPending(at) ? { pending: true } : {}),
        ...titled(p)
      });
    const media = new Set<string>([
      ...(p.featured ? [p.featured] : []),
      ...(p.socialImage ? [p.socialImage] : []),
      ...p.body.flatMap((b) => (isImageBlock(b) ? [b.assetId] : [])),
      ...fileLinks(p.body)
    ]);
    items.push(item(p, target, media));
  }
  for (const p of plan.pages) {
    const target = pageTarget(p);
    itemUrl('page', p, target, () => p.draft, false);
    // A page already here keeps its own pictures: only the files its text links to come.
    const media = new Set<string>([
      ...(p.existing
        ? []
        : [
            ...(p.socialImage ? [p.socialImage] : []),
            ...p.sections.flatMap((x) => x.flatMap((b) => (isImageBlock(b) ? [b.assetId] : []))),
            ...widgetPictures(p)
          ]),
      ...pageFileLinks(p)
    ]);
    items.push(item(p, target, media));
  }
  // The posts and pages already here the import left as they were: their addresses are still the old site's.
  const brought = new Set([...plan.posts.map((p) => p.key), ...plan.pages.map((p) => p.key)]);
  for (const p of reviewed.posts) if (p.existing && !brought.has(p.key)) itemUrl('post', p, postTarget(p), () => false, true);
  for (const p of reviewed.pages) if (p.existing && !brought.has(p.key)) itemUrl('page', p, pageTarget(p), () => false, true);

  // The category, tag, author and posts-page archives, each as the import decided: one in a folder the import guessed
  // for an export (#6294) is not known to be one of the old site's addresses, so the record names none of them.
  const archived = new Map(plan.archiveRedirects.map((r) => [lower(r.from), r]));
  for (const a of plan.archiveSeen ?? []) {
    if (a.unverified) continue;
    // A language's collection's archive (#6313), when the import sends the address there.
    const target = {
      kind: 'collection' as const,
      collectionId: a.archiveOf ?? collectionId,
      ...(a.taxonomy && a.termId ? { taxonomy: a.taxonomy, termId: a.termId } : {}),
      ...(a.authorId ? { authorId: a.authorId } : {})
    };
    const { kind } = a;
    if (a.status === 'unmapped') url({ kind, from: a.address, status: 'unmapped', target, ...(a.reason ? { reason: a.reason } : {}) });
    else if (a.status === 'redirect') {
      const r = a.route === null ? undefined : archived.get(lower(a.route));
      // One the import's choice leaves out is no redirect it makes.
      if (r) url({ kind, from: a.address, status: 'redirect', target, to: r.to, ...(r.pending ? { pending: true } : {}) });
    } else
      url({ kind, from: a.address, status: a.status, target, to: a.to, ...(a.status === 'matched' && a.pending ? { pending: true } : {}) });
  }

  // The old site's feed.
  const feed = { kind: 'feed' as const };
  const oldFeed = (route: string) => `${plan.mount}${route}`;
  if (plan.feedRedirect?.lost)
    url({ kind: 'feed', from: plan.feedRedirect.from, status: 'unmapped', target: feed, reason: plan.feedRedirect.lost });
  else if (plan.feedRedirect) url({ kind: 'feed', from: oldFeed(plan.feedRedirect.from), status: 'redirect', target: feed, to: RSS_HREF });
  if (plan.feedKept) url({ kind: 'feed', from: oldFeed(plan.feedKept), status: 'existing', target: feed, to: RSS_HREF });

  // The old site's own redirects (#6157), last: an address a post, page or archive had too is theirs first.
  for (const row of input.redirections ?? []) url({ ...row });

  // Each item and address as the record keeps them, one that can't be (a key or address longer than it keeps) left out.
  const keys = new Set<string>();
  const kept = items.filter((i) => {
    if (keys.has(i.key) || !WORDPRESS_MIGRATION_ITEM.safeParse(i).success) return false;
    keys.add(i.key);
    return true;
  });
  const batch: WordpressMigrationBatch = {
    id: input.id,
    importedAt: input.importedAt,
    ...(plan.source.siteKey ? { site: plan.source.siteKey } : {}),
    items: kept.slice(0, MAX_MIGRATION_ITEMS),
    urls: urls.filter((u) => WORDPRESS_MIGRATION_URL.safeParse(u).success).slice(0, MAX_MIGRATION_URLS)
  };
  if (!batch.items.length && !batch.urls.length) return null;
  if (!WORDPRESS_MIGRATION_BATCH.safeParse(batch).success) delete batch.site;
  return WORDPRESS_MIGRATION_BATCH.safeParse(batch).success ? batch : null;

  /** What item `p` brought, with the pictures and files of `media` (its media keys) that did not come. */
  function item(p: PlannedPost | PlannedPage, target: MigrationItemTarget, media: ReadonlySet<string>): WordpressMigrationItem {
    const seo: WordpressMigrationItem['seo'] = {};
    const sources = p.migration?.seo ?? {};
    for (const field of WORDPRESS_SEO_FIELDS) {
      if (field === 'socialImage') {
        // The picture it is shared with, from its SEO plugin, once it is in the library.
        const value = p.socialImage && input.assetIds.get(p.socialImage);
        const plugin = p.socialImage && p.migration?.social?.[p.socialImage];
        if (value && plugin) seo.socialImage = { plugin, value };
        continue;
      }
      // A value it is given; a canonical address naming its own ("") gives none.
      const value = p.seo?.[field];
      const plugin = sources[field];
      if (typeof value === 'string' && value && plugin) seo[field] = { plugin, value };
    }
    const missing = new Map<string, { ref: string; reason: MigrationMediaReason; file?: true }>();
    const miss = (ref: string, reason: MigrationMediaReason, file: boolean) => {
      const k = `${reason}\n${file ? 1 : 0}\n${ref}`;
      if (!missing.has(k) && missing.size < MAX_MIGRATION_MISSING)
        missing.set(k, { ref: ref.slice(0, 1000), reason, ...(file ? { file: true } : {}) });
    };
    for (const m of plan.missing)
      if (m.key === p.key) miss(m.ref, m.downloadFailed ? 'download-failed' : m.notFound ? 'not-found' : 'missing', !!m.file);
    // A featured picture whose attachment the export left out, by the attachment's ID.
    if (p.migration?.missingFeatured) miss(`attachment:${p.migration.missingFeatured}`, 'missing', false);
    for (const keys of refused)
      for (const k of keys)
        if (media.has(k)) {
          const m = mediaByKey.get(k);
          miss(m?.ref ?? k, 'refused', !!m?.file);
        }
    const removed = new Set(p.migration?.shortcodes ?? []);
    // Updating a page already here rewrites its text alone: its pictures and the sections its widgets filled stay, and
    // are not looked at again. So what an earlier import could not bring of it is still to be put right, unless the
    // author has said it was (#5797).
    if (target.kind === 'page' && p.existing) {
      const was = earlier.get(migrationItemId(plan.source.siteKey, { key: p.key, target }))?.item;
      // A picture and a file can be the same address: only the one that came is no longer missing.
      const id = (m: { ref: string; file?: true }) => `${m.file ? 1 : 0}\n${m.ref}`;
      const came = new Set([...media].flatMap((k) => (input.assetIds.has(k) && mediaByKey.has(k) ? [id(mediaByKey.get(k)!)] : [])));
      if (!was?.resolved?.includes('missing')) for (const m of was?.missing ?? []) if (!came.has(id(m))) miss(m.ref, m.reason, !!m.file);
      if (!was?.resolved?.includes('shortcodes')) for (const s of was?.shortcodes ?? []) removed.add(s);
    }
    const shortcodes = [...removed].filter((s) => s.length <= 80).slice(0, MAX_MIGRATION_SHORTCODES);
    return {
      key: p.key,
      target,
      seo,
      ...(shortcodes.length ? { shortcodes } : {}),
      ...(missing.size ? { missing: [...missing.values()] } : {}),
      ...(p.migration?.unverifiedAddress ? { unverifiedAddress: true as const } : {})
    };
  }
}
