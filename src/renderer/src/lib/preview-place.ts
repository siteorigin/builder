/**
 * Where the site's preview is when a visitor's link took it to an address with no view of the editor's (#3102): a
 * collection's index (ready-made or designed), a category's archive, a later index page, an old address. The toolbar
 * and Pages name that place in place of the page under it, which stays the page Edit returns to.
 */
import type { ProjectState } from '@shared/types';
import { collectionPages } from './collection-pages';
import { activeWorkspace } from './workspace';
import type { PostRef } from './posts';
import { shownView, viewAt, type TemplateMode } from '@shared/template-view';

export type PreviewPlace = { kind: 'index'; collectionId: string; name: string; path: string } | { kind: 'address'; path: string };

/**
 * The address the site's preview is on with no view of the editor's, while it is what the canvas shows: Preview on the
 * site itself (not a post's preview, which names its own, nor Component Studio, nor under a workspace). Null otherwise.
 */
export function previewAddress(s: {
  sitePreviewAt: string | null;
  openingIndex?: { route: string } | null;
  mode: 'edit' | 'preview';
  workspace: string | null;
  postView: 'write' | 'preview';
  post: PostRef | null;
  definitionMode: { studio?: unknown } | null;
}): string | null {
  if (s.mode !== 'preview' || !!s.definitionMode?.studio || activeWorkspace(s)) return null;
  // A listing selected in the editor is current immediately, including while the frame is between addresses.
  return s.openingIndex?.route ?? s.sitePreviewAt;
}

/** What the address is: a collection's index, by its name, or the address itself. */
export function previewPlace(state: ProjectState, path: string): PreviewPlace {
  const same = (route: string) => route === path || route === `${path}/` || `${route}/` === path;
  for (const index of collectionPages(state).values())
    if (same(index.route)) return { kind: 'index', collectionId: index.collectionId, name: `${index.title} index`, path };
  return { kind: 'address', path };
}

/**
 * What the frame's arrival at `path` makes the site's preview address (sitePreviewAt): the address itself when the
 * site is previewed and it is no page or entry of the editor's, nor the address of the view already shown (a
 * collection's index layout open on its index); null anywhere else, where the editor names its own view.
 */
export function arrivedPreviewAt(
  state: ProjectState,
  s: { pageId: string | null; templateMode: TemplateMode | null; mode: 'edit' | 'preview' },
  path: string
): string | null {
  if (s.mode !== 'preview' || viewAt(state, null, path)) return null;
  const route = shownView(state, s.pageId, s.templateMode)?.route;
  return route && (route === path || route === `${path}/` || `${route}/` === path) ? null : path;
}
