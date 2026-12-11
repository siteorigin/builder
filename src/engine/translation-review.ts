/**
 * How an edit moves the translation review of a page's versions in other languages (#2127, shared/translation-review.ts).
 *
 * When a batch changes what a linked page says, every other version of it not also changed in the same batch is marked
 * as needing review against that change (`pending`), and the page edited moves the changes it was itself waiting on to
 * `updated`: editing a version is taken as bringing it up to date. A version keeps that `updated` record until the
 * author marks it up to date or the other version changes again, and while it does, its own edits are not passed back
 * to the version it is catching up with: translating German after English changed takes several edits, and none of them
 * flags English as behind German.
 *
 * Worked out once per batch, from the project before it and after it, so the order of a batch's operations does not
 * matter and a change made and taken back in one batch flags nothing.
 */
import type { PageDoc, ProjectState, TranslationReviewState } from '@shared/types';
import { translationGroup } from '@shared/languages';
import { isTranslationOf, reviewRecords } from '@shared/translation-review';
import { sameValue } from './restore';

/** A page's settings that say nothing a visitor reads in it: where it is, its language and links, how it is published. */
const NOT_CONTENT = [
  'id',
  'schemaVersion',
  'route',
  'language',
  'translationGroup',
  'translationReview',
  'draft',
  'showHeader',
  'showFooter',
  'preferStaticHtml',
  'passwordProtected',
  'updatedAt'
];
/** Its search settings that are not words: whether it is listed, and the address search engines are told it has. */
const NOT_CONTENT_SEO = ['noindex', 'searchHidden', 'canonical'];
/** An element's look, lock state and name in Layers, which one version may change without the words it shows changing. */
const NOT_CONTENT_NODE = ['name', 'locked', 'styles', 'startStyles', 'overrides', 'itemOverrides', 'appear', 'scrollMotion'];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function without(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out = { ...value };
  for (const k of keys) delete out[k];
  return out;
}

/**
 * What a page says, as compared to tell whether an edit changed it: its words, pictures, links and what it shows.
 * `choices`: with each placement's design choices (variants), which may say something (which plan is recommended)
 * or only change its look (a softer background).
 */
function pageContent(page: PageDoc, choices: boolean): Record<string, unknown> {
  const out = without(page as unknown as Record<string, unknown>, NOT_CONTENT);
  const node = choices ? NOT_CONTENT_NODE : [...NOT_CONTENT_NODE, 'variants'];
  if (isRecord(page.seo)) out.seo = without(page.seo as unknown as Record<string, unknown>, NOT_CONTENT_SEO);
  if (isRecord(page.nodes))
    out.nodes = Object.fromEntries(Object.entries(page.nodes).map(([id, n]) => [id, isRecord(n) ? without(n, node) : n]));
  return out;
}

/**
 * Whether `after` may say something `before` did not: an edit the versions in other languages are told of. A change
 * of a placement's design choices counts, since one may change what it says. Catching up with them (rewritten) takes
 * more: a change of a design choice alone could be only a look.
 */
export function pageContentChanged(before: PageDoc, after: PageDoc, { rewritten = false } = {}): boolean {
  return !sameValue(pageContent(before, !rewritten), pageContent(after, !rewritten));
}

/** Whether a page's change from `before` to `after` is to its translation review alone (see History's own undo). */
export function reviewOnlyChange(before: unknown, after: unknown): boolean {
  const page = (v: unknown) => (isRecord(v) && isRecord(v.nodes) ? { ...v, translationReview: undefined } : null);
  const [a, b] = [page(before), page(after)];
  return !!a && !!b && !sameValue(before, after) && sameValue(a, b);
}

/**
 * A page's translation review with what one History step did to it taken back: each record the step set, changed or
 * removed goes back to how it was before the step while it is still as the step left it; one changed since is kept as
 * it is now. History taking a step back on its own puts back what the page was waiting on then, without working the
 * review out again from the restored words, which the other versions may well already match.
 */
export function revertedReview(current: unknown, stepBefore: unknown, stepAfter: unknown): Record<string, TranslationReviewState> {
  const read = (v: unknown) => (isRecord(v) ? reviewRecords(v as unknown as PageDoc) : {});
  const [now, was, left] = [read(current), read(stepBefore), read(stepAfter)];
  const out = { ...now };
  for (const id of new Set([...Object.keys(was), ...Object.keys(left)])) {
    if (was[id] === left[id] || now[id] !== left[id]) continue;
    if (was[id] === undefined) delete out[id];
    else out[id] = was[id];
  }
  return out;
}

/** `page` holding `review` as its translation review (none when it is empty). */
export function withReview<T extends PageDoc>(page: T, review: Record<string, TranslationReviewState>): T {
  if (Object.keys(review).length ? sameValue(page.translationReview, review) : page.translationReview === undefined) return page;
  const doc: PageDoc = { ...page, translationReview: review };
  if (!Object.keys(review).length) delete doc.translationReview;
  return doc as T;
}

/**
 * `after`, the project a batch leaves `before` as, with its pages' translation review moved by what the batch changed:
 * pages whose records change are new documents in a new map of pages; nothing `before` or `after` holds is changed in
 * place. A record is kept only between pages that were versions of each other before the batch and still are, so a
 * page joining a set (again) starts with nothing to review. Only the pages the batch wrote, the versions its edits
 * flag and the sets it changed are looked at.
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
  // An edited version has caught up with the changes it was waiting on, once its own words or pictures changed.
  const rewritten = new Set(edited.filter((p) => pageContentChanged(was(p.id)!, p, { rewritten: true })).map((p) => p.id));
  for (const id of rewritten) {
    const own = records(id);
    if (Object.values(own).includes('pending')) next.set(id, Object.fromEntries(Object.entries(own).map(([k]) => [k, 'updated' as const])));
  }
  // The sets a page joined or left: every member's records are checked again, so one a member held all along for a
  // page that only now joins does not come back to life.
  const regrouped = new Set<string>();
  for (const p of written) {
    const old = was(p.id);
    const [from, to] = [old && translationGroup(old), translationGroup(p)];
    if (from !== to) for (const g of [from, to]) if (g) regrouped.add(g);
  }
  for (const id of Object.keys(before.pages))
    if (!Object.hasOwn(after.pages, id) && before.pages[id] && translationGroup(before.pages[id]))
      regrouped.add(translationGroup(before.pages[id])!);
  const groups = new Map<string, string[]>();
  if (edited.length || regrouped.size)
    for (const p of Object.values(after.pages)) {
      const g = p && translationGroup(p);
      if (g) groups.set(g, [...(groups.get(g) ?? []), p.id]);
    }
  // Its other versions are behind it: those it was already linked to, not edited alongside it in the same batch (a
  // rewrite is only matched by another rewrite, not a design choice alone), and not one it was catching up with itself.
  const editedIds = new Set(edited.map((p) => p.id));
  for (const page of edited) {
    const started = reviewRecords(was(page.id)!);
    const peers = rewritten.has(page.id) ? rewritten : editedIds;
    for (const id of groups.get(translationGroup(page)!) ?? []) {
      if (peers.has(id) || Object.hasOwn(started, id) || !isTranslationOf(before, was(page.id)!, id)) continue;
      next.set(id, { ...records(id), [page.id]: 'pending' });
    }
  }
  const checked = new Set([...written.map((p) => p.id), ...[...regrouped].flatMap((g) => groups.get(g) ?? [])]);
  for (const id of checked) {
    const page = after.pages[id];
    if (page.translationReview === undefined && !next.has(page.id)) continue;
    const old = was(page.id);
    next.set(
      page.id,
      Object.fromEntries(
        Object.entries(records(page.id)).filter(([id]) => isTranslationOf(after, page, id) && !!old && isTranslationOf(before, old, id))
      )
    );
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
