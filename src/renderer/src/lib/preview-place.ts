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

type CanvasState = {
  sitePreviewAt: string | null;
  openingIndex?: { route: string } | null;
  mode: 'edit' | 'preview';
  workspace: string | null;
  postView: 'write' | 'preview';
  post: PostRef | null;
  definitionMode: { studio?: unknown } | null;
  templateMode?: TemplateMode | null;
  snapshot?: { state: ProjectState } | null;
};

/** The address visited in site Preview outside the editor's current view, when that preview is visible. */
function visitorAddress(s: CanvasState): string | null {
  if (s.mode !== 'preview' || !!s.definitionMode?.studio || activeWorkspace(s)) return null;
  // A listing selected in the editor is current immediately, including while the frame is between addresses.
  return s.openingIndex?.route ?? s.sitePreviewAt;
}

/** A page switcher marks the index the author picked, even while editing its layout. A visitor's link takes precedence. */
export function pageAddress(s: CanvasState): string | null {
  const at = visitorAddress(s);
  if (at !== null || !s.templateMode?.asPage || s.definitionMode || activeWorkspace(s)) return at;
  return s.snapshot?.state.collections[s.templateMode.collectionId]?.settings.route ?? null;
}

/** A ready-made listing has settings in place of an editable layer tree. A custom design has its own layers. */
export function readyMadeIndex(s: CanvasState): string | null {
  const mode = s.templateMode;
  return mode?.asPage && !s.definitionMode && !s.snapshot?.state.collections[mode.collectionId]?.settings.archiveTemplate
    ? mode.collectionId
    : null;
}

export function previewAddress(s: CanvasState): string | null {
  return readyMadeIndex(s) ? pageAddress(s) : visitorAddress(s);
}

/** What the address is: a collection's index, by its name, or the address itself. */
export function previewPlace(state: ProjectState, path: string): PreviewPlace {
  const same = (route: string) => route === path || route === `${path}/` || `${route}/` === path;
  for (const index of collectionPages(state).values())
    if (same(index.route)) return { kind: 'index', collectionId: index.collectionId, name: `${index.title} index`, path };
  return { kind: 'address', path };
}

/**
 * Where what is at `path` in the project `before` is in `after`, when its address has changed: an entry or a page by its
 * own address, and anywhere else under a collection's (its index, a category's archive) by the collection's. Null when
 * it has no address now; undefined when it is where it was, or is nothing the project has.
 */
export function movedAddress(before: ProjectState, after: ProjectState, path: string): string | null | undefined {
  const slashed = (at: string) => (at.endsWith('/') ? at : `${at}/`);
  const from = slashed(path);
  const at = viewAt(before, null, path);
  let to: string | null | undefined;
  if (at) to = ('pageId' in at ? shownView(after, at.pageId, null) : shownView(after, null, at.templateMode))?.route;
  else {
    // The collection whose addresses hold it: the longest, where one's are inside another's.
    const [under] = Object.values(before.collections)
      .filter((c) => c.settings.route && from.startsWith(slashed(c.settings.route)))
      .sort((a, b) => b.settings.route!.length - a.settings.route!.length);
    if (!under) return undefined;
    const now = Object.hasOwn(after.collections, under.settings.id) ? after.collections[under.settings.id].settings.route : undefined;
    to = now && slashed(now) + from.slice(slashed(under.settings.route!).length);
  }
  if (!to) return null;
  return slashed(to) !== from ? to : undefined;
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
