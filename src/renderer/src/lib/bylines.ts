/**
 * A post's byline as the writer edits it (#4331): its credits in order, each an author of the site's directory or a
 * name written out once, changed one step at a time (add, move, remove, rename a name written out), and the batch that
 * takes an author out of the directory with every place that names them credited to someone else in the same change.
 */
import { authorReferences, creditKey, isProfileCredit, MAX_ENTRY_AUTHORS, projectAuthors, writtenCredits } from '@shared/authors';
import type { EditOperation } from '@shared/ops';
import type { AuthorProfile, EntryAuthorCredit, EntryDoc, ProjectState } from '@shared/types';
import { isSyncedCollection } from '@shared/collections';
import { isArticleCollection } from '@shared/content';

/** Whether two credits name the same person: one author by ID, or one name written out as creditKey compares them. */
export function sameCredit(a: EntryAuthorCredit, b: EntryAuthorCredit): boolean {
  if (isProfileCredit(a) || isProfileCredit(b)) return isProfileCredit(a) && isProfileCredit(b) && a.authorId === b.authorId;
  return creditKey(a.credit) === creditKey(b.credit);
}

/**
 * An entry's credits as a list, [] for none: only those that are one (an author's ID, or a name written out), so a
 * byline edited by hand into something else never stops the writer, and its next change stores only real credits.
 */
export const creditsOf = (entry: Pick<EntryDoc, 'authors'> | undefined): EntryAuthorCredit[] =>
  Array.isArray(entry?.authors)
    ? (entry.authors as unknown[]).filter(
        (c): c is EntryAuthorCredit =>
          isProfileCredit(c) || (!!c && typeof c === 'object' && typeof (c as { credit?: unknown }).credit === 'string')
      )
    : [];

/** Why `credit` cannot be added to `credits`, or null when it can: it is already there, or the byline is full. */
export function addCreditProblem(
  credits: readonly EntryAuthorCredit[],
  credit: EntryAuthorCredit,
  authors?: Readonly<Record<string, AuthorProfile>>
): string | null {
  if (credits.some((c) => sameCredit(c, credit))) {
    const name = isProfileCredit(credit) ? (authors?.[credit.authorId]?.name ?? 'That author') : `“${credit.credit.trim()}”`;
    return `${name} is already in the byline.`;
  }
  if (credits.length >= MAX_ENTRY_AUTHORS) return `A byline credits at most ${MAX_ENTRY_AUTHORS} people.`;
  return null;
}

/** `credits` with `credit` added at the end, or null when it cannot be (addCreditProblem). */
export function withCredit(credits: readonly EntryAuthorCredit[], credit: EntryAuthorCredit): EntryAuthorCredit[] | null {
  if (addCreditProblem(credits, credit)) return null;
  return [...credits, isProfileCredit(credit) ? { authorId: credit.authorId } : { credit: credit.credit.trim() }];
}

/** `credits` with the one at `index` moved `by` places (-1 earlier, 1 later), or null when it cannot move that way. */
export function movedCredit(credits: readonly EntryAuthorCredit[], index: number, by: -1 | 1): EntryAuthorCredit[] | null {
  const to = index + by;
  if (index < 0 || index >= credits.length || to < 0 || to >= credits.length) return null;
  const next = [...credits];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** `credits` without the one at `index`: null once none is left, which an entry.update stores as no byline. */
export function withoutCredit(credits: readonly EntryAuthorCredit[], index: number): EntryAuthorCredit[] | null {
  const next = credits.filter((_, i) => i !== index);
  return next.length ? next : null;
}

/**
 * `credits` with the name written out at `index` changed to `text`: null (nothing to change) when it reads the same,
 * when another credit already says it, or when the one at `index` is an author's.
 */
export function renamedCredit(credits: readonly EntryAuthorCredit[], index: number, text: string): EntryAuthorCredit[] | null {
  const was = credits[index];
  const t = text.replace(/\s+/g, ' ').trim();
  if (!was || isProfileCredit(was) || !t || was.credit === t) return null;
  if (credits.some((c, i) => i !== index && sameCredit(c, { credit: t }))) return null;
  return credits.map((c, i) => (i === index ? { credit: t } : c));
}

/**
 * Whether a live session's guest may make `next` of `prior` (#4327, guestEntryChange): the directory's authors it
 * credits stay the same, in the same order; names written out around them may change.
 */
export function guestMayCredit(prior: readonly EntryAuthorCredit[], next: readonly EntryAuthorCredit[] | null): boolean {
  const ids = (list: readonly EntryAuthorCredit[] | null) => (list ?? []).filter(isProfileCredit).map((c) => c.authorId);
  const a = ids(prior);
  const b = ids(next);
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * Whether Content offers the site's authors (#4331): once the site has posts to credit them on (a blog, a news
 * collection) or has authors already. An authorless brochure site never meets them.
 */
export function offersAuthors(state: Pick<ProjectState, 'authors' | 'collections'>): boolean {
  return Object.keys(projectAuthors(state)).length > 0 || Object.values(state.collections ?? {}).some((c) => isArticleCollection(c));
}

/** The authors a byline can offer: not retired, by name. */
export function offeredAuthors(state: Pick<ProjectState, 'authors'>): AuthorProfile[] {
  return Object.values(projectAuthors(state))
    .filter((a) => !a.retired)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/**
 * The names more than one of the directory's authors share, as creditKey compares them (#6847): where two people go by
 * one name, the editor names each with their address too, in every place it lists them.
 */
export function sharedNames(authors: Readonly<Record<string, Pick<AuthorProfile, 'name'>>>): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const a of Object.values(authors)) {
    const k = creditKey(a.name);
    if (seen.has(k)) shared.add(k);
    seen.add(k);
  }
  return shared;
}

/** An author as a choice or an action names them: their name, with their address after it when another shares it. */
export const authorLabel = (a: Pick<AuthorProfile, 'name' | 'slug'>, shared: ReadonlySet<string>): string =>
  shared.has(creditKey(a.name)) ? `${a.name}, ${a.slug}` : a.name;

/**
 * How many entries write out an author's name for themselves (#6847): credits that read as them but reach no author
 * page and count toward no one, so the directory can say why their count is what it is. 0 for a name another author
 * shares, which a written name cannot be told apart from.
 */
export function writtenNameUses(
  state: Pick<ProjectState, 'collections'>,
  author: Pick<AuthorProfile, 'name'>,
  shared: ReadonlySet<string>
): number {
  const key = creditKey(author.name);
  if (shared.has(key)) return 0;
  let n = 0;
  for (const c of Object.values(state.collections ?? {}))
    for (const e of Object.values(c.entries ?? {})) if (creditsOf(e).some((x) => !isProfileCredit(x) && creditKey(x.credit) === key)) n++;
  return n;
}

/** What takes an author's place where they are named, once they leave the directory. */
export type AuthorReplacement = { authorId: string } | { written: true };

/** Where an author is named: posts by collection, and the collections whose new posts they are credited to. */
export interface AuthorUses {
  /** Entries crediting them, by collection ID. */
  entries: Array<{ collectionId: string; entryId: string; title: string }>;
  /** Collections whose new entries are credited to them. */
  defaults: Array<{ collectionId: string; name: string }>;
  /** Entries crediting them that a synced collection holds, which only its source can change. */
  synced: Array<{ collectionId: string; entryId: string; title: string }>;
}

/** Every place the project names `authorId`. */
export function authorUses(state: ProjectState, authorId: string): AuthorUses {
  const uses: AuthorUses = { entries: [], defaults: [], synced: [] };
  for (const r of authorReferences(state)) {
    if (r.authorId !== authorId) continue;
    if (r.kind === 'default') uses.defaults.push({ collectionId: r.collectionId, name: r.name });
    else {
      const place = { collectionId: r.collectionId, entryId: r.entryId, title: r.title };
      (isSyncedCollection(state.collections[r.collectionId]?.settings) ? uses.synced : uses.entries).push(place);
    }
  }
  return uses;
}

/**
 * The one batch that takes `authorId` out of the directory (#4331): each entry crediting them credited instead to
 * `replacement` (another author who still writes, or their name written out) in their place, unless the entry already
 * credits that one, which keeps its own place and spelling; each collection whose new entries were theirs given the
 * other author, or none for a name written out; then the author removed. Null when the author is not in the
 * directory, a synced collection's entry credits them (only its source can change it: authorUses names them), or
 * `replacement` is them, retired or not in the directory.
 */
export function removeAuthorOps(state: ProjectState, authorId: string, replacement: AuthorReplacement): EditOperation[] | null {
  const authors = projectAuthors(state);
  const author = Object.hasOwn(authors, authorId) ? authors[authorId] : undefined;
  if (!author) return null;
  if ('authorId' in replacement) {
    const to = Object.hasOwn(authors, replacement.authorId) ? authors[replacement.authorId] : undefined;
    if (!to || to.id === authorId || to.retired) return null;
  }
  const uses = authorUses(state, authorId);
  if (uses.synced.length) return null;
  // Their name as one credit reads: on one line, no longer than a credit may be.
  const written = writtenCredits(author.name)?.[0] ?? { credit: author.slug };
  const instead: EntryAuthorCredit = 'authorId' in replacement ? { authorId: replacement.authorId } : written;
  const ops: EditOperation[] = [];
  for (const { collectionId, entryId } of uses.entries) {
    const credits = creditsOf(state.collections[collectionId]?.entries[entryId]);
    const kept = credits.some((c) => sameCredit(c, instead));
    const next: EntryAuthorCredit[] = [];
    for (const c of credits) {
      if (!(isProfileCredit(c) && c.authorId === authorId)) next.push(c);
      else if (!kept && !next.some((n) => sameCredit(n, instead))) next.push(instead);
    }
    ops.push({ type: 'entry.update', collectionId, entryId, authors: next.length ? next : null } as EditOperation);
  }
  for (const { collectionId } of uses.defaults)
    ops.push({
      type: 'collection.update',
      collectionId,
      defaultAuthorId: 'authorId' in replacement ? replacement.authorId : null
    } as EditOperation);
  ops.push({ type: 'author.remove', authorId } as EditOperation);
  return ops;
}
