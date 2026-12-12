/** A posts import's plan as the author reviews it (see PostImportPreview). */
import type { PostImportDownloads, PostImportPreview } from '@shared/api';
import { extname } from 'node:path';
import { isConvertedPicture, TIFF_EXTENSIONS } from '@shared/picture-formats';
import { isImageBlock } from '@shared/richtext';
import { bringsSeo, selectPlan, type PostImportPlan } from './plan';
import { pictureFile } from './source';

/** The same file shown under two references (`photo.jpg`, `./photo.jpg`) is one picture. */
const pictures = (plan: PostImportPlan) => new Set(plan.media.filter((m) => !m.file).map(pictureFile)).size;
/**
 * Of those, the TIFF images, and the HEIC photos where this computer has a converter (`heic`), going by their names:
 * each comes in as the web-sized copy the library makes of it (#5603). Without a converter a HEIC photo is refused
 * when it is imported, saying why; one that really holds a JPEG or an AVIF still comes in as that picture.
 */
const converted = (plan: PostImportPlan, heic: boolean) =>
  new Set(
    plan.media.flatMap((m) =>
      !m.file && m.path && isConvertedPicture(m.path) && (heic || TIFF_EXTENSIONS.includes(extname(m.path).slice(1).toLowerCase()))
        ? [pictureFile(m)]
        : []
    )
  ).size;
/** The files the posts and pages link to that the import brings (#3876), each once. */
const files = (plan: PostImportPlan) => new Set(plan.media.flatMap((m) => (m.file && m.path ? [pictureFile(m)] : []))).size;
/** How many pictures `rows` are of: one that several places show is one picture. */
const distinct = (rows: PostImportPlan['missing']) => new Set(rows.map((m) => m.picture)).size;
/** The places the missing pictures go, and how many pictures they are. */
const missing = (plan: PostImportPlan) => {
  const fileCount = distinct(plan.missing.filter((m) => m.file));
  return {
    missing: plan.missing.map(({ post, ref, problem, notFound, file }) => ({
      post,
      ref,
      problem,
      ...(notFound ? { notFound } : {}),
      ...(file ? { file } : {})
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
/** How many old addresses `posts` can't keep working. */
const lostAddresses = (posts: PostImportPlan['posts']) => posts.reduce((n, p) => n + (p.lostAddress ? 1 : 0) + (p.lostAddresses ?? 0), 0);
/** The old addresses updating the posts already here adds, and those it can't. */
const updatedAddresses = (posts: PostImportPlan['posts']) => ({
  kept: addresses(posts),
  pending: addresses(posts.filter((p) => p.draft)),
  lost: lostAddresses(posts)
});
const newTerms = (plan: PostImportPlan) => ({ categories: plan.newTerms.categories, tags: plan.newTerms.tags });
/** The author profiles `plan` makes and those it finds already made (#4339), when it credits any. */
const authors = (plan: PostImportPlan) =>
  plan.authors?.length
    ? {
        authors: { created: plan.authors.filter((a) => a.create).map((a) => a.name), matched: plan.authors.filter((a) => !a.create).length }
      }
    : {};
const archiveRedirects = (plan: PostImportPlan) => ({
  kept: plan.archiveRedirects.length,
  pending: plan.archiveRedirects.filter((r) => r.pending).length,
  // The old site's feed among them when it can't keep working, with its reason (#3660).
  lost: [
    ...plan.archiveRedirectsLost.map(({ from, reason }) => ({ from, reason })),
    ...(plan.feedRedirect?.lost ? [{ from: plan.feedRedirect.from, reason: plan.feedRedirect.lost }] : [])
  ],
  ...(plan.feedRedirect && !plan.feedRedirect.lost ? { feed: plan.feedRedirect.from } : {})
});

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
 * The review of `plan`: every post, those already in the project marked, and the rest as importing with them skipped
 * (the default) brings it. With posts already here, `update` says what updating them instead brings. `heic`: whether
 * this computer has a converter for HEIC photos (Assets' photoDecoder).
 */
export function postImportPreview(id: string, plan: PostImportPlan, heic = true): PostImportPreview {
  const labels = (tax: 'categories' | 'tags', ids: string[] | undefined) => (ids ?? []).map((t) => plan.termLabels[tax][t] ?? t);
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
    ...(plan.source.postTypes ? { postTypes: plan.source.postTypes.map(({ type, count, chosen }) => ({ type, count, chosen })) } : {}),
    ...(plan.customFields
      ? {
          customFields: plan.customFields.offers.map(({ key, name, label, type, count, chosen, existing }) => ({
            key,
            name,
            label,
            type,
            count,
            chosen,
            ...(existing ? { existing } : {})
          }))
        }
      : {}),
    collection: { id: plan.collection.id, name: plan.collection.name, route: plan.collection.route, create: plan.collection.create },
    posts: plan.posts.map((p) => ({
      title: p.title,
      from: p.from,
      date: p.date,
      ...(p.dateAssigned ? { dateAssigned: true } : {}),
      draft: p.draft,
      ...(p.existing ? { draftHere: p.existing.draft } : {}),
      ...(p.draftReason ? { draftReason: p.draftReason } : {}),
      ...(p.wasLive ? { wasLive: true as const } : {}),
      route: p.route,
      ...(p.wantedSlug ? { wantedSlug: p.wantedSlug } : {}),
      ...(p.redirectFrom ? { redirectFrom: p.redirectFrom } : {}),
      ...(p.addressRedirects ? { addressRedirects: p.addressRedirects } : {}),
      ...(p.existing ? { existing: true, ...(p.existing.unread ? { unread: true } : {}) } : {}),
      pictures:
        p.body.filter(isImageBlock).length +
        (p.featured ? 1 : 0) +
        (p.socialImage && p.socialImage !== p.featured && !p.body.some((b) => isImageBlock(b) && b.assetId === p.socialImage) ? 1 : 0),
      categories: labels('categories', p.terms.categories),
      tags: labels('tags', p.terms.tags),
      notes: p.notes
    })),
    pages: plan.pages.map((p) => ({
      title: p.title,
      from: p.from,
      route: p.route,
      draft: p.draft,
      ...(p.existing ? { draftHere: p.existing.draft } : {}),
      ...(p.draftReason ? { draftReason: p.draftReason } : {}),
      ...(p.oldPath ? { oldPath: p.oldPath } : {}),
      ...(p.redirectFrom ? { redirectFrom: p.redirectFrom } : {}),
      ...(p.lostAddress ? { lostAddress: p.lostAddress } : {}),
      ...(p.existing ? { existing: true, ...(p.existing.unread ? { unread: true } : {}), ...(p.existing.kept ? { kept: true } : {}) } : {}),
      notes: p.notes
    })),
    ...(plan.frontPage ? { frontPage: plan.frontPage } : {}),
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
    ...(converted(skip, heic) ? { converted: converted(skip, heic) } : {}),
    ...(files(skip) ? { files: files(skip) } : {}),
    ...missing(skip),
    ...(downloads(skip) ? { downloads: downloads(skip) } : {}),
    newTerms: newTerms(skip),
    // The new posts': one already here keeps a new old address only when it is updated.
    redirects: addresses(plan.posts.filter((p) => !p.existing)),
    redirectsPending: addresses(plan.posts.filter((p) => !p.existing && p.draft)),
    redirectsLost: lostAddresses(plan.posts.filter((p) => !p.existing)),
    // The new posts': one already here takes those its source gives only when it is updated.
    searchSettings: plan.posts.filter((p) => !p.existing && bringsSeo(p.seo)).length,
    // The new pages' the same way, the old front page brought into Home among them (#2775).
    pageSearchSettings: plan.pages.filter((p) => !p.existing && bringsSeo(p.seo)).length,
    skipped: plan.skipped,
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
    archiveRedirects: archiveRedirects(skip),
    ...authors(skip),
    oldSiteLinks: skip.oldSiteLinks,
    problems: skip.problems,
    ...(update
      ? {
          update: {
            posts: update.posts.filter((p) => p.existing).length,
            pages: update.pages.filter((p) => p.existing).length,
            addresses: updatedAddresses(update.posts.filter((p) => p.existing)),
            pictures: pictures(update),
            ...(converted(update, heic) ? { converted: converted(update, heic) } : {}),
            ...(files(update) ? { files: files(update) } : {}),
            ...missing(update),
            ...(downloads(update) ? { downloads: downloads(update) } : {}),
            newTerms: newTerms(update),
            oldSiteLinks: update.oldSiteLinks,
            archiveRedirects: archiveRedirects(update),
            ...authors(update),
            problems: update.problems
          }
        }
      : {})
  };
}
