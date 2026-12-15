/** Which post and collection are in view, also read by the window's live session and navigation listeners. */
import type { Collection, EntryDoc, ProjectState } from '@shared/types';
import { POSTS_COLLECTION_ID, siteEntries } from '@shared/collections';

/** A collection entry the Posts workspace has open. */
export interface PostRef {
  collectionId: string;
  entryId: string;
}

/** The collection the workspace shows: the one asked for while it exists, else the blog, else the first. */
export function postsCollection(state: ProjectState, wanted?: string | null): Collection | undefined {
  const all = state.collections ?? {};
  if (wanted && Object.hasOwn(all, wanted)) return all[wanted];
  if (Object.hasOwn(all, POSTS_COLLECTION_ID)) return all[POSTS_COLLECTION_ID];
  const first = Object.keys(all).sort()[0];
  return first ? all[first] : undefined;
}

/**
 * The collection the Content list shows: the open entry's (the list turns to it, and turning the list elsewhere lets
 * the entry go), else the one it was turned to (`listed`, the store's contentCollection), else the blog, else the
 * first. Read from the open entry first, an entry opened from anywhere is named with its own collection in the same
 * render. The list's head, the toolbar, the Inspector, the composer and the writer all name this one, so the window
 * gives one answer to which collection is in front.
 */
export function listedCollection(
  state: ProjectState,
  listed: string | null | undefined,
  post: PostRef | null | undefined
): Collection | undefined {
  const all = state.collections ?? {};
  return postsCollection(state, post && Object.hasOwn(all, post.collectionId) ? post.collectionId : listed);
}

/** The entry a reference names, while it is still in that collection. */
export function postAt(state: ProjectState, ref: PostRef | null | undefined): EntryDoc | undefined {
  if (!ref) return undefined;
  const c = Object.hasOwn(state.collections ?? {}, ref.collectionId) ? state.collections[ref.collectionId] : undefined;
  return c && Object.hasOwn(c.entries, ref.entryId) ? c.entries[ref.entryId] : undefined;
}

/**
 * What the Posts workspace puts in front of the editor (#578): its writer, over the canvas (also with no post chosen,
 * and while a Preview waits for what was typed to save), or the post it opened, previewed on the canvas whichever panel
 * the sidebar shows. Null while neither is: the editor shows its page. The toolbar and the Inspector speak of the post
 * meanwhile, never of the page under the writer, so nothing changed there lands on that page.
 */
export function postWorkspace(s: {
  workspace: string | null;
  postView: 'write' | 'preview';
  mode: 'edit' | 'preview';
  post: PostRef | null;
}): 'write' | 'preview' | null {
  if (s.workspace === 'posts' && s.postView === 'write') return 'write';
  return s.postView === 'preview' && s.mode === 'preview' && s.post ? 'preview' : null;
}

/**
 * What becomes of a post's preview chosen in the toolbar while it waits for the writer's save (#700), asked of every
 * change of the editor's state: it waits while the writer is in front in Preview in the opening it was asked in. It
 * ends once a mode is chosen, the post is previewed some other way or another opening starts, and once the writer is
 * left with Preview still on it is undone (Edit comes back), since no preview began.
 */
export function waitingPreview(
  s: { workspace: string | null; postView: 'write' | 'preview'; mode: 'edit' | 'preview'; workspaceKey: string | undefined },
  askedIn: string | undefined
): 'waits' | 'ends' | 'undone' {
  if (s.workspaceKey !== askedIn || s.mode !== 'preview' || s.postView !== 'write') return 'ends';
  return s.workspace === 'posts' ? 'waits' : 'undone';
}

/**
 * What the editor shows while the Posts workspace is in front: the post written or previewed (none chosen yet in the
 * writer), or where a visitor went on to from its preview, as the canvas last reported (`at`, null until it has: the
 * post is still on its way). That is another post, a page of the site, or an address that is neither (an old one, the
 * not-found page).
 */
export type PostShown =
  | { kind: 'post'; ref: PostRef | null; title: string; draft: boolean }
  | { kind: 'page'; pageId: string }
  | { kind: 'address'; path: string };

const named = (ref: PostRef, e: EntryDoc): PostShown => ({
  kind: 'post',
  ref,
  title: typeof e.title === 'string' && e.title ? e.title : 'Untitled',
  draft: e.draft !== false
});

export function postShown(
  state: ProjectState,
  workspace: 'write' | 'preview',
  post: PostRef | null,
  at: string | null,
  listed: string | null = null,
  index = false
): PostShown {
  if (workspace === 'preview' && at !== null) {
    // As the canvas resolves an address (lib/template-view viewAt): an entry's page first, then the site's pages.
    const same = (route: string) => route === at || route === `${at}/`;
    const hit = siteEntries(state).find((e) => same(e.route));
    if (hit) return named({ collectionId: hit.collection.settings.id, entryId: hit.entry.id }, hit.entry);
    const page = Object.values(state.pages).find((p) => same(p.route));
    return page ? { kind: 'page', pageId: page.id } : { kind: 'address', path: at };
  }
  const entry = postAt(state, post);
  if (entry && post) return named(post, entry);
  // None open: the workspace, named as its list's head names it (the collection it shows, by its own name, or Content
  // while the sidebar shows all the collections, or the project has none yet).
  const collection = index ? undefined : listedCollection(state, listed, post);
  return { kind: 'post', ref: null, title: collection ? collection.settings.name : 'Content', draft: false };
}
