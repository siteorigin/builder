/**
 * The readers' comments a WordPress import leaves on the old site (#6284), as its review, its receipt and the list copied
 * from it say them. An import brings none: only how many anyone could read, and under which posts and pages, is known.
 */
import type { PostImportPreview, PostImportThread } from './api';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** A post or page with comments left behind, as the review counts it. */
export interface CommentedItem {
  title: string;
  comments: number;
  kind: 'post' | 'page';
}

/**
 * The posts and pages of review `preview` whose comments the import as chosen leaves behind, in the review's order: the
 * new ones, those already here that `updates` says are updated, and the old posts page while anything comes in.
 */
export function commentedItems(
  preview: Pick<PostImportPreview, 'posts' | 'pages' | 'readerComments'>,
  updates: { post: (p: PostImportPreview['posts'][number]) => boolean; page: (p: PostImportPreview['pages'][number]) => boolean }
): CommentedItem[] {
  const posts = preview.posts.filter((p) => !p.existing || updates.post(p));
  const pages = preview.pages.filter((p) => !p.existing || updates.page(p));
  const index = posts.length || pages.length ? preview.readerComments?.postsPage : undefined;
  return [
    ...posts.flatMap((p) => (p.comments ? [{ title: p.title, comments: p.comments, kind: 'post' as const }] : [])),
    ...pages.flatMap((p) => (p.comments ? [{ title: p.title, comments: p.comments, kind: 'page' as const }] : [])),
    ...(index ? [{ ...index, kind: 'page' as const }] : [])
  ];
}

/** The same of a receipt's: one with no place here to open is the old posts page. */
export const threadItems = (threads: readonly PostImportThread[]): CommentedItem[] =>
  threads.map(({ title, comments, at }) => ({ title, comments, kind: at?.kind ?? 'page' }));

/** "22 approved comments on 10 posts and 1 page". */
export function commentsCounted(items: readonly CommentedItem[]): string {
  const posts = items.filter((x) => x.kind === 'post').length;
  const pages = items.length - posts;
  const on = [posts ? plural(posts, 'post', 'posts') : '', pages ? plural(pages, 'page', 'pages') : ''].filter(Boolean).join(' and ');
  return `${approved(items.reduce((n, x) => n + x.comments, 0))} on ${on}`;
}

/** "2 approved comments". */
export const approved = (n: number): string => plural(n, 'approved comment', 'approved comments');

/** What a comment service does for old conversations: nothing here moves them into one. */
export const COMMENT_SERVICE_NOTE =
  'A comment service you add to a collection takes new comments under its posts. SiteOrigin Studio doesn’t move the old ones into it.';

/** Where a thread was: its whole address on the old site at `site`, or its path alone when the site is not known. */
export function threadAddress(thread: Pick<PostImportThread, 'was'>, site: string | undefined): string | undefined {
  if (!thread.was) return undefined;
  try {
    // On the site's own host, whatever the path starts with (`//archive/`).
    return site ? new URL(new URL(site).origin + thread.was).href : thread.was;
  } catch {
    return thread.was;
  }
}

/** A thread as a line of the copied list: what to look for, and where on the old site it is. */
export function threadLine(thread: PostImportThread, site: string | undefined): string {
  const at = threadAddress(thread, site);
  return `${thread.title}: ${approved(thread.comments)} not imported.${at ? ` ${at}` : ''}`;
}
