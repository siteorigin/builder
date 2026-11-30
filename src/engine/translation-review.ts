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
import { translationGroup } from '@shared/languages';
import { isTranslationOf, reviewRecords } from '@shared/translation-review';
import { sameValue } from './restore';

/** A page's settings that say nothing a visitor reads in it: where it is, its language and links, how it is published. */
const NOT_CONTENT = ['id', 'schemaVersion', 'route', 'language', 'translationGroup', 'translationReview', 'draft', 'showHeader', 'showFooter', 'preferStaticHtml', 'updatedAt'];
/** Its search settings that are not words: whether it is listed, and the address search engines are told it has. */
const NOT_CONTENT_SEO = ['noindex', 'searchHidden', 'canonical'];
/**
 * An element's look and its name in Layers, which one version may change without the words it shows changing. A
 * placement's design choices (variants) stay: one may say something, such as which plan is recommended.
 */
const NOT_CONTENT_NODE = ['name', 'styles', 'overrides', 'itemOverrides', 'appear'];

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

/** Whether a page's change from `before` to `after` is to its translation review alone (see History's own undo). */
export function reviewOnlyChange(before: unknown, after: unknown): boolean {
  const page = (v: unknown) => (isRecord(v) && isRecord(v.nodes) ? { ...v, translationReview: undefined } : null);
  const [a, b] = [page(before), page(after)];
  return !!a && !!b && !sameValue(before, after) && sameValue(a, b);
}

/**
 * `after`, the project a batch leaves `before` as, with its pages' translation review moved by what the batch changed:
 * pages whose records change are new documents in a new map of pages; nothing `before` or `after` holds is changed in
 * place. A record is kept only between pages that were versions of each other before the batch and still are, so a
 * page joining a set (again) starts with nothing to review. Only the pages the batch wrote, and the versions its edits
 * flag, are looked at.
 */
export function settleTranslationReview(before: ProjectState, after: ProjectState): void {
  if (after.pages === before.pages) return;
  const next = new Map<string, Record<string, TranslationReviewState>>();
  const records = (id: string) => next.get(id) ?? reviewRecords(after.pages[id]);
  const was = (id: string) => (Object.hasOwn(before.pages, id) ? before.pages[id] : undefined);
  const written = Object.values(after.pages).filter((p) => p && p !== was(p.id));
  const edited = written.filter((p) => {
    const old = was(p.id);
    return !!old && !!translationGroup(p) && pageContentChanged(old, p);
  });
  // An edited version has caught up with the changes it was waiting on.
  for (const page of edited) {
    const own = records(page.id);
    if (Object.values(own).includes('pending')) next.set(page.id, Object.fromEntries(Object.entries(own).map(([id, s]) => [id, 'updated' as const])));
  }
  // Its other versions are behind it: those it was already linked to, and not one it was catching up with itself.
  if (edited.length) {
    const groups = new Map<string, string[]>();
    for (const p of Object.values(after.pages)) {
      const g = p && translationGroup(p);
      if (g) groups.set(g, [...(groups.get(g) ?? []), p.id]);
    }
    for (const page of edited) {
      const started = reviewRecords(was(page.id)!);
      for (const id of groups.get(translationGroup(page)!) ?? []) {
        if (id === page.id || Object.hasOwn(started, id) || !isTranslationOf(before, was(page.id)!, id)) continue;
        next.set(id, { ...records(id), [page.id]: 'pending' });
      }
    }
  }
  for (const page of written) {
    if (page.translationReview === undefined && !next.has(page.id)) continue;
    const old = was(page.id);
    next.set(page.id, Object.fromEntries(Object.entries(records(page.id)).filter(([id]) => isTranslationOf(after, page, id) && !!old && isTranslationOf(before, old, id))));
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
