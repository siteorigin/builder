/** A posts import's plan as the author reviews it (see PostImportPreview). */
import type {
  PostImportArchiveRedirects,
  PostImportDifference,
  PostImportDownloads,
  PostImportNewTerms,
  PostImportPreview
} from '@shared/api';
import { isConvertedPicture } from '@shared/picture-formats';
import { addressKey } from '@shared/routes';
import { isImageBlock } from '@shared/richtext';
import { bringsSeo, selectPlan, type PostImportPlan } from './plan';
import { pictureFile } from './source';
import { addressDifference } from './compare';

/** The same file shown under two references (`photo.jpg`, `./photo.jpg`) is one picture. */
const pictures = (plan: PostImportPlan) => new Set(plan.media.filter((m) => !m.file).map(pictureFile)).size;
/**
 * Of those, the HEIC photos and TIFF images, going by their names: each comes in as the web-sized copy the library
 * makes of it (#5603). Where this computer has no converter for HEIC photos the review has left them out (leaveOutHeic).
 */
const converted = (plan: PostImportPlan) =>
  new Set(plan.media.flatMap((m) => (!m.file && m.path && isConvertedPicture(m.path) ? [pictureFile(m)] : []))).size;
/** The files the posts and pages link to that the import brings (#3876), each once. */
const files = (plan: PostImportPlan) => new Set(plan.media.flatMap((m) => (m.file && m.path ? [pictureFile(m)] : []))).size;
/** How many pictures `rows` are of: one that several places show is one picture. */
const distinct = (rows: PostImportPlan['missing']) => new Set(rows.map((m) => m.picture)).size;
/** The places the missing pictures go, and how many pictures they are. */
const missing = (plan: PostImportPlan) => {
  const fileCount = distinct(plan.missing.filter((m) => m.file));
  return {
    missing: plan.missing.map(({ post, key, ref, problem, picture, notFound, file, featured, unaddable }) => ({
      post,
      ref,
      problem,
      ...(notFound ? { notFound } : {}),
      // A file's identity, so that the places linking to one file are said as one file (#6194).
      ...(file ? { file, picture, item: key, ...(unaddable ? { unaddable } : {}) } : {}),
      ...(featured ? { featured } : {})
    })),
    missingCount: distinct(plan.missing.filter((m) => !m.file)),
    ...(fileCount ? { missingFileCount: fileCount } : {})
  };
};

/** The addresses `plan`'s missing pictures may be downloaded from (#2131), each once. */
export function offeredDownloads(plan: PostImportPlan): string[] {
  return [...new Set(plan.missing.flatMap((m) => (m.download ? [m.download] : [])))];
}

/** What downloading `plan`'s missing pictures offers, and what came of it, when there is anything to say. */
function downloads(plan: PostImportPlan): PostImportDownloads | undefined {
  const offered = offeredDownloads(plan);
  const byHost = new Map<string, number>();
  for (const u of offered) {
    const host = new URL(u).host;
    byHost.set(host, (byHost.get(host) ?? 0) + 1);
  }
  const hosts = [...byHost].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([h]) => h);
  const downloaded = new Set(plan.media.flatMap((m) => (m.downloaded ? [m.path] : []))).size;
  const failed = distinct(plan.missing.filter((m) => m.downloadFailed));
  // Whether the pictures offered are shown by posts, pages or both, for the review to say which (#2783).
  const pageKeys = new Set(plan.pages.map((p) => p.key));
  const offering = plan.missing.filter((m) => m.download);
  const onPages = offering.some((m) => m.key !== undefined && pageKeys.has(m.key));
  const onPosts = offering.some((m) => m.key === undefined || !pageKeys.has(m.key));
  const from = onPages ? (onPosts ? 'both' : 'pages') : 'posts';
  // Of those offered, the files the posts link to (#3876), for the review to say what it downloads.
  const files = new Set(offering.flatMap((m) => (m.file ? [m.download!] : []))).size;
  return offered.length || downloaded || failed
    ? { offered: offered.length, hosts, from, downloaded, failed, ...(files ? { files } : {}) }
    : undefined;
}
/** How many old addresses `posts` keep working. */
const addresses = (posts: PostImportPlan['posts']) =>
  posts.reduce((n, p) => n + (p.redirectFrom ? 1 : 0) + (p.addressRedirects?.length ?? 0), 0);
/** How many of `posts` have an old address no one has confirmed (#6154), when any do. */
const unverified = (posts: PostImportPlan['posts']) => {
  const n = posts.filter((p) => p.migration?.unverifiedAddress).length;
  return n ? { redirectsUnverified: n } : {};
};
/** How many old addresses `posts` can't keep working. */
const lostAddresses = (posts: PostImportPlan['posts']) => posts.reduce((n, p) => n + (p.lostAddress ? 1 : 0) + (p.lostAddresses ?? 0), 0);
/** The old addresses updating the posts already here adds, and those it can't. */
const updatedAddresses = (posts: PostImportPlan['posts']) => ({
  kept: addresses(posts),
  pending: addresses(posts.filter((p) => p.draft)),
  lost: lostAddresses(posts)
});
/** The terms `plan` adds: categories, tags, and each grouping's a WordPress site's own taxonomy fills that it adds to (#6153). */
const newTerms = (plan: PostImportPlan): PostImportNewTerms => {
  const groupings = (plan.ownGroupings ?? []).flatMap(({ id, label }) =>
    plan.newTerms[id]?.length ? [{ label, terms: plan.newTerms[id] }] : []
  );
  return { categories: plan.newTerms.categories, tags: plan.newTerms.tags, ...(groupings.length ? { groupings } : {}) };
};
/** The author profiles `plan` makes and those it finds already made (#4339), when it credits any. */
const authors = (plan: PostImportPlan) =>
  plan.authors?.length
    ? {
        authors: { created: plan.authors.filter((a) => a.create).map((a) => a.name), matched: plan.authors.filter((a) => !a.create).length }
      }
    : {};
const archiveRedirects = (plan: PostImportPlan) => {
  // Those in a folder guessed for an export (#6294) are counted apart: none is known to be the old site's.
  const guessedIn = (r: { from: string }) => plan.archiveSources[addressKey(r.from)]?.unverified;
  const known = plan.archiveRedirects.filter((r) => !guessedIn(r));
  const unverified = (plan.archiveGuessed ?? []).flatMap(({ taxonomy, folder }) => {
    const addresses = plan.archiveRedirects.filter((r) => guessedIn(r) === taxonomy).length;
    return addresses ? [{ grouping: taxonomy, folder, addresses }] : [];
  });
  return {
    kept: known.length,
    pending: known.filter((r) => r.pending).length,
    // The old site's feed among them when it can't keep working, with its reason (#3660).
    lost: [
      ...plan.archiveRedirectsLost.map(({ from, reason }) => ({ from, reason })),
      ...(plan.feedRedirect?.lost ? [{ from: plan.feedRedirect.from, reason: plan.feedRedirect.lost }] : [])
    ],
    ...(plan.feedRedirect && !plan.feedRedirect.lost ? { feed: plan.feedRedirect.from } : {}),
    ...unknownArchives(plan),
    ...(unverified.length ? { unverified } : {}),
    ...numberedPages(plan, known)
  };
};

/** The later pages of the old archives among those kept (#6286), with how many posts a page listed there and here. */
function numberedPages(plan: PostImportPlan, kept: Array<{ from: string }>): Pick<PostImportArchiveRedirects, 'numbered'> {
  const addresses = kept.filter((r) => plan.archiveSources[addressKey(r.from)]?.numbered).length;
  const sizes = plan.archivePageSizes;
  return addresses && sizes ? { numbered: { addresses, ...sizes } } : {};
}

/**
 * The groupings of a WordPress site's own taxonomies whose terms' old archive addresses aren't known (#6153), each with
 * how many of its terms the posts `plan` brings are filed under: one none of them is is left out.
 */
function unknownArchives(plan: PostImportPlan): Pick<PostImportArchiveRedirects, 'unknown' | 'unsure'> {
  const counted = (list: PostImportPlan['archiveUnknown']) =>
    (list ?? []).flatMap(({ taxonomy, label, reason }) => {
      const terms = new Set(plan.posts.flatMap((p) => p.terms[taxonomy] ?? []));
      return terms.size ? [{ label, terms: terms.size, reason }] : [];
    });
  const unknown = counted(plan.archiveUnknown);
  // And those whose terms' pages here the old site may never have served (#6209).
  const unsure = counted(plan.visibilityUnknown);
  return { ...(unknown.length ? { unknown } : {}), ...(unsure.length ? { unsure } : {}) };
}

/**
 * The new pages' old addresses: kept at the page itself or sent on to it (pending while it is a draft), or lost. The old
 * front page's is neither: it stays the website's own, with its Home page.
 */
function pageAddresses(plan: PostImportPlan): PostImportPreview['pageAddresses'] {
  const fresh = plan.pages.filter((p) => !p.existing && p.oldPath && !p.frontPage);
  const kept = fresh.filter((p) => !p.lostAddress);
  return { kept: kept.length, pending: kept.filter((p) => p.draft).length, lost: fresh.length - kept.length };
}

/**
 * What updating the posts already here brings, as `update` (selectPlan's choice to update them, with any kept as they
 * are, #5708) has it: how many posts and pages it updates, and the pictures, terms, addresses and the rest of it.
 */
export function updateSummary(update: PostImportPlan): NonNullable<PostImportPreview['update']> {
  return {
    posts: update.posts.filter((p) => p.existing).length,
    pages: update.pages.filter((p) => p.existing).length,
    addresses: updatedAddresses(update.posts.filter((p) => p.existing)),
    pictures: pictures(update),
    ...(converted(update) ? { converted: converted(update) } : {}),
    ...(files(update) ? { files: files(update) } : {}),
    ...missing(update),
    ...(downloads(update) ? { downloads: downloads(update) } : {}),
    newTerms: newTerms(update),
    oldSiteLinks: update.oldSiteLinks,
    archiveRedirects: archiveRedirects(update),
    ...authors(update),
    problems: update.problems
  };
}

/**
 * What updating a post already here would change of it (#5708): what comparing it with the entry found, and the old
 * addresses its source gives it now that updating keeps working.
 */
function differences(p: PostImportPlan['posts'][number]): PostImportDifference[] {
  if (!p.existing || p.existing.unread) return [];
  return [...(p.existing.differs ?? []), ...addressDifference(p)];
}

/**
 * What updating a page already here would change of it (#6213): what comparing it with the page found, and the old
 * address its source gives it now that updating keeps working.
 */
export function pageDifferences(p: PostImportPlan['pages'][number], differs = p.existing?.differs): PostImportDifference[] {
  if (!p.existing || p.existing.unread || p.existing.kept) return [];
  return [...(differs ?? []), ...(p.redirectFrom ? (['addresses'] as const) : [])];
}

/**
 * The review of `plan`: every post, those already in the project marked, and the rest as importing with them skipped
 * (the default) brings it. With posts already here, `update` says what updating them instead brings.
 */
export function postImportPreview(id: string, plan: PostImportPlan): PostImportPreview {
  // A new page of a website folder that asked not to be listed (#5969) says so, apart from those kept as drafts.
  const hidden = (p: PostImportPlan['pages'][number]) =>
    plan.source.kind !== 'static-site' || p.existing || !p.seo?.noindex
      ? []
      : [
          p.draft
            ? 'It asked search engines not to list it, so Hide from search engines is on for when you publish it.'
            : 'It asked search engines not to list it, so Hide from search engines is on. It is still part of the website, not a draft.'
        ];
  const labels = (tax: string, ids: string[] | undefined) => (ids ?? []).map((t) => plan.termLabels[tax]?.[t] ?? t);
  // A post's terms of each grouping a WordPress site's own taxonomy fills (#6153), under its name.
  const groupingsOf = (terms: PostImportPlan['posts'][number]['terms']) => {
    const groupings = (plan.ownGroupings ?? []).flatMap(({ id, label }) =>
      terms[id]?.length ? [{ label, terms: labels(id, terms[id]) }] : []
    );
    return groupings.length ? { groupings } : {};
  };
  const existing = plan.posts.filter((p) => p.existing).length;
  const skip = selectPlan(plan, 'skip');
  // Pages already here are updated with the posts (#2276): either one offers the choice.
  const update = existing || plan.pages.some((p) => p.existing) ? selectPlan(plan, 'update') : null;
  return {
    id,
    kind: plan.source.kind,
    source: plan.source.label,
    // A WordPress site by its whole address, the folder it was installed in too (#4102): the same as the key it is known by.
    ...(plan.source.kind === 'wordpress' && plan.source.siteKey
      ? { site: plan.source.siteKey }
      : plan.source.site
        ? { site: plan.source.site }
        : {}),
    ...(plan.source.dump ? { dump: true as const } : {}),
    ...(plan.source.readNote ? { readNote: plan.source.readNote } : {}),
    ...(plan.source.postTypes
      ? {
          postTypes: plan.source.postTypes.map(({ type, count, chosen, address }) => ({
            type,
            count,
            chosen,
            ...(address ? { address: { base: address.base, confirmed: address.confirmed } } : {})
          }))
        }
      : {}),
    ...(plan.chooseTypes && plan.problems.length === 1 ? { chooseTypes: true as const } : {}),
    // The pages an export's author can name as the old posts page (#6127), and the one named.
    ...(plan.source.postsPageOffer
      ? {
          postsPage: {
            pages: plan.source.postsPageOffer.pages.map(({ id, title, oldPath }) => ({ id, title, ...(oldPath ? { path: oldPath } : {}) })),
            chosen: plan.source.postsPageOffer.chosen ?? null
          }
        }
      : {}),
    ...(plan.customFields
      ? {
          customFields: plan.customFields.offers.map(
            ({ key, name, label, type, count, chosen, existing, conflict, list, firstOnly, relabel, ids, values }) => ({
              key,
              name,
              label,
              type,
              count,
              chosen,
              values: [...values],
              ...(existing ? { existing } : {}),
              ...(conflict ? { conflict: structuredClone(conflict) } : {}),
              ...(relabel ? { relabel } : {}),
              ...(list ? { list } : {}),
              ...(firstOnly ? { firstOnly: structuredClone(firstOnly) } : {}),
              ...(ids ? { ids: structuredClone(ids) } : {})
            })
          ),
          ...(plan.customFields.sample ? { customFieldSample: structuredClone(plan.customFields.sample) } : {})
        }
      : {}),
    collection: {
      id: plan.collection.id,
      name: plan.collection.name,
      route: plan.collection.route,
      create: plan.collection.create,
      // Of records (#6142), and made for one custom post type in place of the collection the review was opened for.
      ...(plan.collection.records ? { records: plan.collection.records.follows ? {} : { edited: true as const } } : {}),
      ...(plan.collection.forType ? { forType: { type: plan.collection.forType.type, from: plan.collection.forType.from } } : {})
    },
    posts: plan.posts.map((p) => ({
      title: p.title,
      from: p.from,
      date: p.date,
      ...(p.dateAssigned ? { dateAssigned: true } : {}),
      draft: p.draft,
      ...(p.existing ? { draftHere: p.existing.draft } : {}),
      ...(p.draftReason ? { draftReason: p.draftReason } : {}),
      ...(p.wasLive ? { wasLive: true as const } : {}),
      ...(p.comments ? { comments: p.comments } : {}),
      route: p.route,
      ...(p.wantedSlug ? { wantedSlug: p.wantedSlug } : {}),
      ...(p.redirectFrom ? { redirectFrom: p.redirectFrom } : {}),
      ...(p.addressRedirects ? { addressRedirects: p.addressRedirects } : {}),
      ...(p.existing ? { existing: true, key: p.entryId, ...(p.existing.unread ? { unread: true } : {}) } : {}),
      ...(differences(p).length ? { differs: differences(p) } : {}),
      ...(p.existing?.compare && !p.existing.unread ? { compare: p.existing.compare } : {}),
      pictures:
        p.body.filter(isImageBlock).length +
        (p.featured ? 1 : 0) +
        (p.socialImage && p.socialImage !== p.featured && !p.body.some((b) => isImageBlock(b) && b.assetId === p.socialImage) ? 1 : 0),
      categories: labels('categories', p.terms.categories),
      tags: labels('tags', p.terms.tags),
      ...groupingsOf(p.terms),
      notes: p.notes
    })),
    pages: plan.pages.map((p) => ({
      title: p.title,
      from: p.from,
      route: p.route,
      draft: p.draft,
      ...(p.existing ? { draftHere: p.existing.draft } : {}),
      ...(p.draftReason ? { draftReason: p.draftReason } : {}),
      ...(p.comments ? { comments: p.comments } : {}),
      ...(p.oldPath ? { oldPath: p.oldPath } : {}),
      ...(p.redirectFrom ? { redirectFrom: p.redirectFrom } : {}),
      ...(p.lostAddress ? { lostAddress: p.lostAddress } : {}),
      ...(p.existing
        ? { existing: true, key: p.pageId, ...(p.existing.unread ? { unread: true } : {}), ...(p.existing.kept ? { kept: true } : {}) }
        : {}),
      ...(pageDifferences(p).length ? { differs: pageDifferences(p) } : {}),
      ...(p.existing?.compare && !p.existing.unread && !p.existing.kept ? { compare: p.existing.compare } : {}),
      notes: [...p.notes, ...hidden(p)]
    })),
    ...(plan.frontPage ? { frontPage: plan.frontPage } : {}),
    ...(plan.draftLinkNotes ? { draftLinkNotes: plan.draftLinkNotes } : {}),
    ...(plan.draftPostLinkNotes ? { draftPostLinkNotes: plan.draftPostLinkNotes } : {}),
    ...(plan.starterPages ? { starterPages: plan.starterPages } : {}),
    // The old site's settings (#3705), without the keys their pictures have here.
    ...(plan.settings
      ? {
          settings: plan.settings.map(({ key, value, now, chosen, same, problem }) => ({
            key,
            value,
            now,
            chosen,
            ...(same ? { same } : {}),
            ...(problem ? { problem } : {})
          })),
          content: plan.content !== false
        }
      : {}),
    pageAddresses: pageAddresses(plan),
    existing,
    pictures: pictures(skip),
    ...(converted(skip) ? { converted: converted(skip) } : {}),
    ...(files(skip) ? { files: files(skip) } : {}),
    ...missing(skip),
    ...(downloads(skip) ? { downloads: downloads(skip) } : {}),
    newTerms: newTerms(skip),
    // The new posts': one already here keeps a new old address only when it is updated.
    redirects: addresses(plan.posts.filter((p) => !p.existing)),
    redirectsPending: addresses(plan.posts.filter((p) => !p.existing && p.draft)),
    redirectsLost: lostAddresses(plan.posts.filter((p) => !p.existing)),
    ...unverified(plan.posts.filter((p) => !p.existing)),
    // The new posts': one already here takes those its source gives only when it is updated.
    searchSettings: plan.posts.filter((p) => !p.existing && bringsSeo(p.seo)).length,
    // The new pages' the same way, the old front page brought into Home among them (#2775).
    pageSearchSettings: plan.pages.filter((p) => !p.existing && bringsSeo(p.seo)).length,
    skipped: plan.skipped,
    // What no post or page of the review says of the comments left behind (#6284).
    ...(plan.source.postsPageThread || plan.source.commentsUnread
      ? {
          readerComments: {
            ...(plan.source.postsPageThread
              ? { postsPage: { title: plan.source.postsPageThread.title, comments: plan.source.postsPageThread.comments } }
              : {}),
            ...(plan.source.commentsUnread ? { unknown: true as const } : {})
          }
        }
      : {}),
    // A website's own files, which come into Assets with its pages (#4562).
    ...(plan.siteFiles
      ? {
          siteFiles: {
            stylesheets: plan.siteFiles.stylesheets.map((f) => f.rel),
            fonts: plan.siteFiles.fonts.length,
            pictures: plan.siteFiles.pictures.length
          }
        }
      : {}),
    ...(plan.brandTokens
      ? { brandTokens: plan.brandTokens.rows.map((r) => ({ label: r.label, group: r.group, value: r.value, theme: r.theme })) }
      : {}),
    ...(plan.translations
      ? {
          translations: {
            languages: plan.translations.languages.map((l) => ({ ...l })),
            linked: plan.translations.linked,
            sets: plan.translations.sets,
            pages: plan.translations.pages,
            posts: plan.translations.posts
          }
        }
      : {}),
    // Only those the new posts go to are offered: one holding posts already here alone is no choice.
    ...(plan.editions?.editions.some((e) => e.posts > 0)
      ? {
          editions: {
            collections: plan
              .editions!.editions.filter((e) => e.posts > 0)
              .map((e) => ({
                name: e.name,
                route: e.route,
                language: e.language,
                create: e.create,
                posts: e.posts
              })),
            chosen: plan.editions!.chosen,
            sets: plan.editions!.sets
          }
        }
      : {}),
    archiveRedirects: archiveRedirects(skip),
    ...(plan.archiveFolders ? { archiveFolders: plan.archiveFolders.map((f) => ({ ...f })) } : {}),
    ...authors(skip),
    oldSiteLinks: skip.oldSiteLinks,
    problems: skip.problems,
    ...(update ? { update: updateSummary(update) } : {})
  };
}
