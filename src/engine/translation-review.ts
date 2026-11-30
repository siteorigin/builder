/**
 * How an edit moves the translation review of a page's versions in other languages (#2127, shared/translation-review.ts).
 *
 * When a batch changes what a linked page says, every other version of it is marked as needing review against that
 * change (`pending`), and the page edited moves the changes it was itself waiting on to `updated`: editing a version
 * is taken as bringing it up to date. A version keeps that `updated` record until the author marks it up to date or the
 * other version changes again, and while it does, its own edits are not passed back to the version it is catching up
 * with: translating German after English changed takes several edits, and none of them flags English as behind German.
 *
 * Worked out once per batch, from the project before it and after it, so the order of a batch's operations does not
 * matter and a change made and taken back in one batch flags nothing.
 */
import type { PageDoc, ProjectState, TranslationReviewState } from '@shared/types';
import { translationPeers } from '@shared/languages';
import { reviewRecords } from '@shared/translation-review';
import { sameValue } from './restore';

/** A page's settings that say nothing a visitor reads in it: where it is, its language and links, how it is published. */
const NOT_CONTENT = ['id', 'schemaVersion', 'route', 'language', 'translationGroup', 'translationReview', 'draft', 'showHeader', 'showFooter', 'preferStaticHtml', 'updatedAt'];
/** Its search settings that are not words: whether it is listed, and the address search engines are told it has. */
const NOT_CONTENT_SEO = ['noindex', 'searchHidden', 'canonical'];
/** An element's look and its name in Layers, which one version may change without the words it shows changing. */
const NOT_CONTENT_NODE = ['name', 'styles', 'overrides', 'itemOverrides', 'variants', 'appear'];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function without(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out = { ...value };
  for (const k of keys) delete out[k];
  return out;
}

/** What a page says, as compared to tell whether an edit changed it: its words, pictures, links and what it shows. */
function pageContent(page: PageDoc): Record<string, unknown> {
  const out = without(page as unknown as Record<string, unknown>, NOT_CONTENT);
  if (isRecord(page.seo)) out.seo = without(page.seo as unknown as Record<string, unknown>, NOT_CONTENT_SEO);
  if (isRecord(page.article)) out.article = without(page.article as unknown as Record<string, unknown>, ['hidden']);
  if (isRecord(page.nodes)) out.nodes = Object.fromEntries(Object.entries(page.nodes).map(([id, n]) => [id, isRecord(n) ? without(n, NOT_CONTENT_NODE) : n]));
  return out;
}

/** Whether `after` says something `before` did not: an edit a version in another language needs to follow. */
export function pageContentChanged(before: PageDoc, after: PageDoc): boolean {
  return !sameValue(pageContent(before), pageContent(after));
}

/**
 * `after`, the project a batch leaves `before` as, with its pages' translation review moved by what the batch changed:
 * pages whose records change are new documents in a new map of pages; nothing `before` or `after` holds is changed in
 * place. Records naming a page that is no longer another version of the page (unlinked, removed) are dropped.
 */
export function settleTranslationReview(before: ProjectState, after: ProjectState): void {
  if (after.pages === before.pages) return;
  const next = new Map<string, Record<string, TranslationReviewState>>();
  const records = (id: string) => next.get(id) ?? reviewRecords(after.pages[id]);
  const was = (id: string) => (Object.hasOwn(before.pages, id) ? before.pages[id] : undefined);
  const edited = Object.values(after.pages).filter((p) => {
    const old = p && was(p.id);
    return !!old && old !== p && pageContentChanged(old, p);
  });
  // An edited version has caught up with the changes it was waiting on.
  for (const page of edited) {
    const own = records(page.id);
    if (Object.values(own).includes('pending')) next.set(page.id, Object.fromEntries(Object.entries(own).map(([id, s]) => [id, 'updated' as const])));
  }
  // Its other versions are behind it: those it was already linked to, and not one it was catching up with itself. A
  // page that only now joins a set starts with nothing to review.
  for (const page of edited) {
    const started = reviewRecords(was(page.id)!);
    const linked = new Set(translationPeers(before, was(page.id)!).map((p) => p.id));
    for (const peer of translationPeers(after, page)) {
      if (!linked.has(peer.id) || Object.hasOwn(started, peer.id)) continue;
      next.set(peer.id, { ...records(peer.id), [page.id]: 'pending' });
    }
  }
  for (const page of Object.values(after.pages)) {
    if (!page || (page.translationReview === undefined && !next.has(page.id))) continue;
    const peers = new Set(translationPeers(after, page).map((p) => p.id));
    next.set(page.id, Object.fromEntries(Object.entries(records(page.id)).filter(([id]) => peers.has(id))));
  }
  let pages = after.pages;
  for (const [id, review] of next) {
    const page = after.pages[id];
    const empty = !Object.keys(review).length;
    if (empty ? page.translationReview === undefined : sameValue(page.translationReview, review)) continue;
    const doc: PageDoc = { ...page, translationReview: review };
    if (empty) delete doc.translationReview;
    if (pages === after.pages) pages = { ...pages };
    pages[id] = doc;
  }
  after.pages = pages;
}
